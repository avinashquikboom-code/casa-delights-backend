const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');
const { parsePagination, paginatedResponse } = require('../../utils/pagination');
const { calculateOrderTotals, getShippingConfig } = require('../../utils/pricing');
const { logAudit } = require('../../middleware/audit');

const router = express.Router();

const createOrderSchema = z.object({
  addressId: z.string().optional(),
  shippingAddress: z
    .object({
      fullName: z.string().min(2),
      phone: z.string().min(8),
      line1: z.string().min(4),
      line2: z.string().optional().nullable(),
      landmark: z.string().optional().nullable(),
      city: z.string().min(2),
      state: z.string().min(2),
      pincode: z.string().regex(/^\d{6}$/),
      country: z.string().default('India'),
    })
    .optional(),
  paymentMethod: z.enum(['RAZORPAY', 'COD']).default('RAZORPAY'),
  couponCode: z.string().optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
  giftMessage: z.string().max(300).optional().nullable(),
  idempotencyKey: z.string().max(120).optional(),
});

const updateStatusSchema = z.object({
  status: z.enum([
    'PENDING',
    'CONFIRMED',
    'PREPARING',
    'PACKED',
    'SHIPPED',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED',
    'RETURN_REQUESTED',
    'RETURNED',
    'REFUNDED',
  ]),
  note: z.string().max(300).optional(),
});

function generateOrderNumber() {
  const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CD-${datePart}-${rand}`;
}

async function ensureCustomerId(user) {
  if (user.customerId) return user.customerId;
  const existing = await prisma.customer.findUnique({ where: { userId: user.id } });
  if (existing) return existing.id;
  const created = await prisma.customer.create({ data: { userId: user.id } });
  return created.id;
}

// Create order from authenticated user's cart
router.post(
  '/',
  authenticate,
  validate(createOrderSchema),
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey || null;

    if (idempotencyKey) {
      const existingOrder = await prisma.order.findUnique({
        where: { idempotencyKey: String(idempotencyKey) },
        include: { items: true, payments: true, shipment: true },
      });
      if (existingOrder) {
        return res.json({ success: true, data: existingOrder, idempotentReplay: true });
      }
    }

    const shippingCfg = await getShippingConfig();
    if (req.body.paymentMethod === 'COD' && !shippingCfg.codEnabled) {
      throw ApiError.badRequest('Cash on Delivery is currently disabled by store administrator');
    }

    let addressSnapshot = req.body.shippingAddress || null;
    let resolvedAddressId = null;
    if (req.body.addressId) {
      const addr = await prisma.address.findUnique({ where: { id: req.body.addressId } });
      if (!addr || addr.customerId !== customerId) {
        throw ApiError.badRequest('Invalid shipping address selected');
      }
      resolvedAddressId = addr.id;
      addressSnapshot = {
        fullName: addr.fullName,
        phone: addr.phone,
        line1: addr.line1,
        line2: addr.line2,
        landmark: addr.landmark,
        city: addr.city,
        state: addr.state,
        pincode: addr.pincode,
        country: addr.country,
      };
    }
    if (!addressSnapshot) {
      throw ApiError.badRequest('Please provide a shipping address');
    }

    const cart = await prisma.cart.findUnique({
      where: { customerId },
      include: {
        items: {
          include: {
            product: { include: { images: { where: { isPrimary: true }, take: 1 } } },
            variant: { include: { inventory: true } },
          },
        },
      },
    });
    if (!cart || cart.items.length === 0) {
      throw ApiError.badRequest('Your cart is empty');
    }

    const couponToUse = req.body.couponCode ?? cart.couponCode;
    const totals = await calculateOrderTotals(cart.items, couponToUse, req.body.paymentMethod);

    const order = await prisma.$transaction(async (tx) => {
      // Check and safely deduct/reserve stock
      for (const item of cart.items) {
        const inv = await tx.inventory.findUnique({ where: { variantId: item.variantId } });
        const available = (inv?.quantity ?? 0) - (inv?.reservedQty ?? 0);
        if (!inv || available < item.quantity) {
          throw ApiError.badRequest(
            `Insufficient stock for ${item.product.name} (${item.variant.name}). Available: ${Math.max(0, available)}`
          );
        }
        if (req.body.paymentMethod === 'COD') {
          await tx.inventory.update({
            where: { id: inv.id },
            data: { quantity: { decrement: item.quantity } },
          });
          await tx.inventoryLog.create({
            data: {
              inventoryId: inv.id,
              change: -item.quantity,
              reason: 'COD order placed',
              actorId: req.user.id,
            },
          });
        } else {
          await tx.inventory.update({
            where: { id: inv.id },
            data: { reservedQty: { increment: item.quantity } },
          });
        }
      }

      const created = await tx.order.create({
        data: {
          orderNumber: generateOrderNumber(),
          customerId,
          addressId: resolvedAddressId,
          shippingAddress: addressSnapshot,
          status: req.body.paymentMethod === 'COD' ? 'CONFIRMED' : 'PENDING',
          paymentMethod: req.body.paymentMethod,
          paymentStatus: 'PENDING',
          subtotal: totals.subtotal,
          discountAmount: totals.discountAmount,
          shippingAmount: totals.shippingAmount,
          taxAmount: totals.taxAmount,
          totalAmount: totals.totalAmount,
          couponCode: totals.coupon?.code || null,
          notes: req.body.notes || null,
          giftMessage: req.body.giftMessage || null,
          idempotencyKey: idempotencyKey ? String(idempotencyKey) : null,
          items: { create: totals.lineItems },
        },
        include: { items: true, payments: true, shipment: true },
      });

      if (totals.coupon) {
        await tx.coupon.update({
          where: { id: totals.coupon.id },
          data: { usedCount: { increment: 1 } },
        });
      }

      // Clear cart immediately for COD; for Razorpay keep cleared once placed to prevent dupes
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({ where: { id: cart.id }, data: { couponCode: null } });

      // Notify customer
      await tx.notification.create({
        data: {
          userId: req.user.id,
          title: `Order ${created.orderNumber} ${req.body.paymentMethod === 'COD' ? 'Confirmed' : 'Created'}`,
          message:
            req.body.paymentMethod === 'COD'
              ? `Your COD order of ₹${Number(created.totalAmount).toFixed(0)} has been confirmed and is being freshly baked.`
              : `Please complete payment of ₹${Number(created.totalAmount).toFixed(0)} to confirm your order.`,
          type: 'ORDER',
          data: { orderId: created.id, orderNumber: created.orderNumber },
        },
      });

      return created;
    });

    await logAudit({
      req,
      action: 'CREATE_ORDER',
      entity: 'Order',
      entityId: order.id,
      details: { orderNumber: order.orderNumber, totalAmount: Number(order.totalAmount), paymentMethod: order.paymentMethod },
    });

    res.status(201).json({ success: true, data: order });
  })
);

// Customer's own orders
router.get(
  '/my',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const { page, limit, skip } = parsePagination(req.query, 10, 50);
    const [total, items] = await Promise.all([
      prisma.order.count({ where: { customerId } }),
      prisma.order.findMany({
        where: { customerId },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          items: true,
          payments: { orderBy: { createdAt: 'desc' }, take: 1 },
          shipment: { include: { events: { orderBy: { eventTime: 'desc' } } } },
        },
      }),
    ]);
    res.json({ success: true, data: paginatedResponse(items, total, page, limit) });
  })
);

// Public order tracking by order number
router.get(
  '/track/:orderNumber',
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findUnique({
      where: { orderNumber: req.params.orderNumber.trim().toUpperCase() },
      include: {
        items: { select: { productName: true, variantName: true, quantity: true, imageUrl: true, totalPrice: true } },
        shipment: { include: { events: { orderBy: { eventTime: 'desc' } } } },
      },
    });
    if (!order) throw ApiError.notFound('Order not found with this order number');
    res.json({
      success: true,
      data: {
        orderNumber: order.orderNumber,
        status: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        createdAt: order.createdAt,
        shippingCity: order.shippingAddress?.city,
        shippingState: order.shippingAddress?.state,
        items: order.items,
        shipment: order.shipment,
      },
    });
  })
);

// Admin: list all orders
router.get(
  '/',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const { status, paymentStatus, search } = req.query;
    const where = {};
    if (status) where.status = status;
    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (search) {
      where.OR = [
        { orderNumber: { contains: search, mode: 'insensitive' } },
        { customer: { user: { name: { contains: search, mode: 'insensitive' } } } },
        { customer: { user: { email: { contains: search, mode: 'insensitive' } } } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: { include: { user: { select: { name: true, email: true, phone: true } } } },
          items: true,
          payments: { orderBy: { createdAt: 'desc' }, take: 1 },
          shipment: true,
        },
      }),
    ]);

    res.json({ success: true, data: paginatedResponse(items, total, page, limit) });
  })
);

// Get single order (owner or admin)
router.get(
  '/:id',
  authenticate,
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findFirst({
      where: { OR: [{ id: req.params.id }, { orderNumber: req.params.id }] },
      include: {
        customer: { include: { user: { select: { name: true, email: true, phone: true } } } },
        items: true,
        payments: { include: { refunds: true }, orderBy: { createdAt: 'desc' } },
        shipment: { include: { events: { orderBy: { eventTime: 'desc' } } } },
      },
    });
    if (!order) throw ApiError.notFound('Order not found');
    const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPS', 'SUPPORT'].includes(req.user.role);
    if (!isAdmin && order.customer.userId !== req.user.id) {
      throw ApiError.forbidden('You cannot view this order');
    }
    res.json({ success: true, data: order });
  })
);

// Admin: update order status
router.patch(
  '/:id/status',
  authenticate,
  requireAdmin,
  validate(updateStatusSchema),
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: { customer: true, items: true },
    });
    if (!order) throw ApiError.notFound('Order not found');

    const updated = await prisma.order.update({
      where: { id: req.params.id },
      data: { status: req.body.status },
      include: { items: true, shipment: true, payments: true },
    });

    await prisma.notification.create({
      data: {
        userId: order.customer.userId,
        title: `Order ${order.orderNumber} Updated`,
        message: req.body.note || `Your order status is now ${req.body.status.replace(/_/g, ' ')}.`,
        type: 'ORDER',
        data: { orderId: order.id, status: req.body.status },
      },
    });

    await logAudit({
      req,
      action: 'UPDATE_ORDER_STATUS',
      entity: 'Order',
      entityId: order.id,
      details: { from: order.status, to: req.body.status, note: req.body.note },
    });

    res.json({ success: true, data: updated });
  })
);

// Customer cancel order (only while PENDING/CONFIRMED)
router.post(
  '/:id/cancel',
  authenticate,
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: { customer: true, items: true },
    });
    if (!order) throw ApiError.notFound('Order not found');
    const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPS'].includes(req.user.role);
    if (!isAdmin && order.customer.userId !== req.user.id) {
      throw ApiError.forbidden('You cannot cancel this order');
    }
    if (!['PENDING', 'CONFIRMED', 'PREPARING'].includes(order.status)) {
      throw ApiError.badRequest('Order can no longer be cancelled at this stage');
    }

    const cancelled = await prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        const inv = await tx.inventory.findUnique({ where: { variantId: item.variantId } });
        if (!inv) continue;
        if (order.paymentMethod === 'RAZORPAY' && order.paymentStatus === 'PENDING') {
          await tx.inventory.update({
            where: { id: inv.id },
            data: { reservedQty: Math.max(0, inv.reservedQty - item.quantity) },
          });
        } else {
          await tx.inventory.update({
            where: { id: inv.id },
            data: { quantity: { increment: item.quantity } },
          });
          await tx.inventoryLog.create({
            data: {
              inventoryId: inv.id,
              change: item.quantity,
              reason: `Order ${order.orderNumber} cancelled`,
              referenceId: order.id,
              actorId: req.user.id,
            },
          });
        }
      }
      return tx.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
    });

    await logAudit({ req, action: 'CANCEL_ORDER', entity: 'Order', entityId: order.id });
    res.json({ success: true, data: cancelled });
  })
);

module.exports = router;
