const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { calculateOrderTotals } = require('../../utils/pricing');

const router = express.Router();

const addItemSchema = z.object({
  productId: z.string().min(1),
  variantId: z.string().min(1),
  quantity: z.coerce.number().int().min(1).max(50).default(1),
});

const updateItemSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(50),
});

const applyCouponSchema = z.object({
  code: z.string().min(1).max(40).nullable(),
});

async function ensureCustomerId(user) {
  if (user.customerId) return user.customerId;
  const existing = await prisma.customer.findUnique({ where: { userId: user.id } });
  if (existing) return existing.id;
  const created = await prisma.customer.create({ data: { userId: user.id } });
  return created.id;
}

async function getFormattedCart(customerId, paymentMethod = 'RAZORPAY') {
  let cart = await prisma.cart.findUnique({
    where: { customerId },
    include: {
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          product: {
            include: {
              images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 1 },
            },
          },
          variant: { include: { inventory: true } },
        },
      },
    },
  });
  if (!cart) {
    cart = await prisma.cart.create({ data: { customerId }, include: { items: true } });
  }

  const summary = await calculateOrderTotals(cart.items || [], cart.couponCode, paymentMethod);
  return {
    id: cart.id,
    couponCode: summary.coupon ? summary.coupon.code : null,
    couponError: summary.couponError,
    items: (cart.items || []).map((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
      productName: item.product.name,
      slug: item.product.slug,
      variantName: item.variant.name,
      sku: item.variant.sku,
      weightGrams: item.variant.weightGrams,
      unitPrice: Number(item.variant.price),
      compareAtPrice: item.variant.compareAtPrice ? Number(item.variant.compareAtPrice) : null,
      lineTotal: Number(item.variant.price) * item.quantity,
      availableStock: (item.variant.inventory?.quantity ?? 0) - (item.variant.inventory?.reservedQty ?? 0),
      imageUrl: item.product.images?.[0]?.url || null,
    })),
    subtotal: summary.subtotal,
    discountAmount: summary.discountAmount,
    shippingAmount: summary.shippingAmount,
    taxAmount: summary.taxAmount,
    totalAmount: summary.totalAmount,
    freeShippingThreshold: summary.freeShippingThreshold,
    codEnabled: summary.codEnabled,
    itemCount: (cart.items || []).reduce((sum, i) => sum + i.quantity, 0),
  };
}

router.get(
  '/',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const data = await getFormattedCart(customerId, req.query.paymentMethod === 'COD' ? 'COD' : 'RAZORPAY');
    res.json({ success: true, data });
  })
);

router.post(
  '/items',
  authenticate,
  validate(addItemSchema),
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const { productId, variantId, quantity } = req.body;

    const variant = await prisma.productVariant.findUnique({
      where: { id: variantId },
      include: { inventory: true, product: true },
    });
    if (!variant || variant.productId !== productId || !variant.isActive || !variant.product.isActive) {
      throw ApiError.notFound('Selected product variant is unavailable');
    }

    const available = (variant.inventory?.quantity ?? 0) - (variant.inventory?.reservedQty ?? 0);
    let cart = await prisma.cart.findUnique({ where: { customerId } });
    if (!cart) cart = await prisma.cart.create({ data: { customerId } });

    const existing = await prisma.cartItem.findUnique({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
    });
    const nextQty = (existing?.quantity || 0) + quantity;
    if (available < nextQty) {
      throw ApiError.badRequest(`Only ${Math.max(0, available)} unit(s) available in stock`);
    }

    if (existing) {
      await prisma.cartItem.update({ where: { id: existing.id }, data: { quantity: nextQty } });
    } else {
      await prisma.cartItem.create({
        data: { cartId: cart.id, productId, variantId, quantity },
      });
    }

    const data = await getFormattedCart(customerId);
    res.status(201).json({ success: true, data });
  })
);

router.patch(
  '/items/:itemId',
  authenticate,
  validate(updateItemSchema),
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const item = await prisma.cartItem.findUnique({
      where: { id: req.params.itemId },
      include: { cart: true, variant: { include: { inventory: true } } },
    });
    if (!item || item.cart.customerId !== customerId) {
      throw ApiError.notFound('Cart item not found');
    }
    const available = (item.variant.inventory?.quantity ?? 0) - (item.variant.inventory?.reservedQty ?? 0);
    if (req.body.quantity > available) {
      throw ApiError.badRequest(`Only ${Math.max(0, available)} unit(s) available in stock`);
    }
    await prisma.cartItem.update({ where: { id: item.id }, data: { quantity: req.body.quantity } });
    const data = await getFormattedCart(customerId);
    res.json({ success: true, data });
  })
);

router.delete(
  '/items/:itemId',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const item = await prisma.cartItem.findUnique({
      where: { id: req.params.itemId },
      include: { cart: true },
    });
    if (!item || item.cart.customerId !== customerId) {
      throw ApiError.notFound('Cart item not found');
    }
    await prisma.cartItem.delete({ where: { id: item.id } });
    const data = await getFormattedCart(customerId);
    res.json({ success: true, data });
  })
);

router.post(
  '/coupon',
  authenticate,
  validate(applyCouponSchema),
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const code = req.body.code ? req.body.code.trim().toUpperCase() : null;
    await prisma.cart.upsert({
      where: { customerId },
      update: { couponCode: code },
      create: { customerId, couponCode: code },
    });
    const data = await getFormattedCart(customerId);
    if (code && data.couponError) {
      throw ApiError.badRequest(data.couponError);
    }
    res.json({ success: true, data });
  })
);

router.delete(
  '/',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const cart = await prisma.cart.findUnique({ where: { customerId } });
    if (cart) {
      await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
      await prisma.cart.update({ where: { id: cart.id }, data: { couponCode: null } });
    }
    const data = await getFormattedCart(customerId);
    res.json({ success: true, data });
  })
);

module.exports = router;
module.exports.getFormattedCart = getFormattedCart;
