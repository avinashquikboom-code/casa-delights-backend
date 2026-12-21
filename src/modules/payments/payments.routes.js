const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const env = require('../../config/env');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');
const { parsePagination, paginatedResponse } = require('../../utils/pagination');
const { logAudit } = require('../../middleware/audit');

const router = express.Router();

const createOrderSchema = z.object({
  orderId: z.string().min(1),
});

const verifySchema = z.object({
  orderId: z.string().min(1),
  razorpayOrderId: z.string().min(1),
  razorpayPaymentId: z.string().min(1),
  razorpaySignature: z.string().min(1),
});

const refundSchema = z.object({
  amount: z.coerce.number().positive().optional(),
  reason: z.string().max(300).optional(),
});

async function callRazorpayApi(path, method = 'POST', body = null) {
  const auth = Buffer.from(`${env.razorpay.keyId}:${env.razorpay.keySecret}`).toString('base64');
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  if (!res.ok) {
    throw ApiError.badRequest(data?.error?.description || 'Razorpay API error', data?.error);
  }
  return data;
}

async function finalizeCapturedPayment({ payment, providerPaymentId, providerSignature = null, rawPayload = null, method = null }) {
  return prisma.$transaction(async (tx) => {
    const freshPayment = await tx.payment.findUnique({ where: { id: payment.id } });
    if (freshPayment.status === 'CAPTURED') {
      return { alreadyCaptured: true, payment: freshPayment };
    }

    const updatedPayment = await tx.payment.update({
      where: { id: payment.id },
      data: {
        providerPaymentId,
        providerSignature: providerSignature || freshPayment.providerSignature,
        status: 'CAPTURED',
        method: method || freshPayment.method || 'RAZORPAY',
        rawPayload: rawPayload || freshPayment.rawPayload,
      },
    });

    const order = await tx.order.findUnique({
      where: { id: payment.orderId },
      include: { items: true, customer: true },
    });

    if (order && order.paymentStatus !== 'CAPTURED') {
      // Convert reserved inventory into deducted stock
      for (const item of order.items) {
        const inv = await tx.inventory.findUnique({ where: { variantId: item.variantId } });
        if (inv) {
          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              quantity: Math.max(0, inv.quantity - item.quantity),
              reservedQty: Math.max(0, inv.reservedQty - item.quantity),
            },
          });
          await tx.inventoryLog.create({
            data: {
              inventoryId: inv.id,
              change: -item.quantity,
              reason: `Prepaid order ${order.orderNumber} paid`,
              referenceId: order.id,
            },
          });
        }
      }

      await tx.order.update({
        where: { id: order.id },
        data: {
          paymentStatus: 'CAPTURED',
          status: order.status === 'PENDING' ? 'CONFIRMED' : order.status,
        },
      });

      await tx.notification.create({
        data: {
          userId: order.customer.userId,
          title: `Payment Received — ${order.orderNumber}`,
          message: `Thank you! Your payment of ₹${Number(order.totalAmount).toFixed(0)} is confirmed. We are baking your delights fresh.`,
          type: 'PAYMENT',
          data: { orderId: order.id, paymentId: updatedPayment.id },
        },
      });
    }

    return { alreadyCaptured: false, payment: updatedPayment };
  });
}

// Create Razorpay order for checkout (Website & Flutter)
router.post(
  '/razorpay/order',
  authenticate,
  validate(createOrderSchema),
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findUnique({
      where: { id: req.body.orderId },
      include: { customer: true, payments: true },
    });
    if (!order) throw ApiError.notFound('Order not found');
    if (order.customer.userId !== req.user.id) throw ApiError.forbidden('Not your order');
    if (order.paymentStatus === 'CAPTURED') {
      throw ApiError.badRequest('This order has already been paid');
    }

    const amountPaise = Math.round(Number(order.totalAmount) * 100);
    let rzpOrderId;
    let mode = 'live';

    if (env.razorpay.isConfigured) {
      const rzpOrder = await callRazorpayApi('/orders', 'POST', {
        amount: amountPaise,
        currency: 'INR',
        receipt: order.orderNumber,
        notes: { orderId: order.id, orderNumber: order.orderNumber },
      });
      rzpOrderId = rzpOrder.id;
    } else {
      // Safe development sandbox order when keys are not yet configured
      mode = 'sandbox';
      rzpOrderId = `order_cd_${crypto.randomBytes(8).toString('hex')}`;
    }

    const payment = await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: 'RAZORPAY',
        providerOrderId: rzpOrderId,
        amount: order.totalAmount,
        currency: 'INR',
        status: 'PENDING',
      },
    });

    res.status(201).json({
      success: true,
      data: {
        paymentId: payment.id,
        orderId: order.id,
        orderNumber: order.orderNumber,
        razorpayOrderId: rzpOrderId,
        amount: amountPaise,
        currency: 'INR',
        keyId: env.razorpay.keyId || 'rzp_test_sandbox_mode',
        mode,
      },
    });
  })
);

// Verify Razorpay payment signature (HMAC-SHA256)
router.post(
  '/razorpay/verify',
  authenticate,
  validate(verifySchema),
  asyncHandler(async (req, res) => {
    const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
    const payment = await prisma.payment.findUnique({
      where: { providerOrderId: razorpayOrderId },
      include: { order: { include: { customer: true } } },
    });
    if (!payment || payment.orderId !== orderId) {
      throw ApiError.notFound('Payment record not found');
    }
    if (payment.order.customer.userId !== req.user.id) {
      throw ApiError.forbidden('Not authorized to verify this payment');
    }

    if (env.razorpay.isConfigured) {
      const expected = crypto
        .createHmac('sha256', env.razorpay.keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest('hex');

      const valid =
        expected.length === razorpaySignature.length &&
        crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(razorpaySignature));

      if (!valid) {
        await prisma.payment.update({
          where: { id: payment.id },
          data: { status: 'FAILED', errorDescription: 'Signature verification failed' },
        });
        throw ApiError.badRequest('Invalid Razorpay payment signature');
      }
    }

    const result = await finalizeCapturedPayment({
      payment,
      providerPaymentId: razorpayPaymentId,
      providerSignature: razorpaySignature,
      rawPayload: req.body,
    });

    const updatedOrder = await prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, payments: true, shipment: true },
    });

    res.json({
      success: true,
      data: {
        verified: true,
        alreadyCaptured: result.alreadyCaptured,
        order: updatedOrder,
      },
    });
  })
);

// Razorpay Webhook with signature verification & idempotency
router.post(
  '/razorpay/webhook',
  asyncHandler(async (req, res) => {
    const signature = req.headers['x-razorpay-signature'];
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);

    if (env.razorpay.webhookSecret) {
      const expected = crypto
        .createHmac('sha256', env.razorpay.webhookSecret)
        .update(rawBody)
        .digest('hex');
      if (!signature || expected !== signature) {
        throw ApiError.unauthorized('Invalid Razorpay webhook signature');
      }
    }

    const eventType = req.body?.event || 'unknown';
    const entity = req.body?.payload?.payment?.entity || {};
    const eventId = req.headers['x-razorpay-event-id'] || `${eventType}_${entity.id || Date.now()}`;

    const existingEvent = await prisma.webhookEvent.findUnique({ where: { eventId } });
    if (existingEvent?.processed) {
      return res.json({ success: true, duplicate: true });
    }

    await prisma.webhookEvent.upsert({
      where: { eventId },
      update: {},
      create: {
        provider: 'RAZORPAY',
        eventId,
        eventType,
        payload: req.body,
      },
    });

    if ((eventType === 'payment.captured' || eventType === 'order.paid') && entity.order_id) {
      const payment = await prisma.payment.findUnique({ where: { providerOrderId: entity.order_id } });
      if (payment) {
        await finalizeCapturedPayment({
          payment,
          providerPaymentId: entity.id,
          rawPayload: req.body,
          method: entity.method,
        });
      }
    } else if (eventType === 'payment.failed' && entity.order_id) {
      await prisma.payment.updateMany({
        where: { providerOrderId: entity.order_id, status: { not: 'CAPTURED' } },
        data: {
          status: 'FAILED',
          errorCode: entity.error_code || null,
          errorDescription: entity.error_description || 'Payment failed',
        },
      });
    }

    await prisma.webhookEvent.update({
      where: { eventId },
      data: { processed: true, processedAt: new Date() },
    });

    res.json({ success: true });
  })
);

// Admin: list payments / transactions
router.get(
  '/',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const { status, search } = req.query;
    const where = {};
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { providerOrderId: { contains: search, mode: 'insensitive' } },
        { providerPaymentId: { contains: search, mode: 'insensitive' } },
        { order: { orderNumber: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.payment.count({ where }),
      prisma.payment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          order: {
            select: {
              id: true,
              orderNumber: true,
              status: true,
              customer: { include: { user: { select: { name: true, email: true } } } },
            },
          },
          refunds: true,
        },
      }),
    ]);

    res.json({ success: true, data: paginatedResponse(items, total, page, limit) });
  })
);

// Admin: issue refund
router.post(
  '/:paymentId/refund',
  authenticate,
  requireAdmin,
  validate(refundSchema),
  asyncHandler(async (req, res) => {
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.paymentId },
      include: { order: true, refunds: true },
    });
    if (!payment) throw ApiError.notFound('Payment not found');
    if (payment.status !== 'CAPTURED' && payment.status !== 'PARTIALLY_REFUNDED') {
      throw ApiError.badRequest('Only captured payments can be refunded');
    }

    const alreadyRefunded = payment.refunds.reduce((sum, r) => sum + Number(r.amount), 0);
    const refundable = Number(payment.amount) - alreadyRefunded;
    const amount = req.body.amount ? Math.min(req.body.amount, refundable) : refundable;
    if (amount <= 0) throw ApiError.badRequest('Payment is already fully refunded');

    let providerRefundId = `rfnd_cd_${crypto.randomBytes(6).toString('hex')}`;
    if (env.razorpay.isConfigured && payment.providerPaymentId) {
      const rzpRefund = await callRazorpayApi(`/payments/${payment.providerPaymentId}/refund`, 'POST', {
        amount: Math.round(amount * 100),
        notes: { reason: req.body.reason || 'Admin refund' },
      });
      providerRefundId = rzpRefund.id;
    }

    const isFull = amount >= refundable - 0.01;
    const refund = await prisma.$transaction(async (tx) => {
      const created = await tx.refund.create({
        data: {
          paymentId: payment.id,
          providerRefundId,
          amount,
          reason: req.body.reason || 'Refund initiated by admin',
          status: 'PROCESSED',
        },
      });
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: isFull ? 'REFUNDED' : 'PARTIALLY_REFUNDED' },
      });
      await tx.order.update({
        where: { id: payment.orderId },
        data: {
          paymentStatus: isFull ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
          ...(isFull ? { status: 'REFUNDED' } : {}),
        },
      });
      return created;
    });

    await logAudit({
      req,
      action: 'REFUND_PAYMENT',
      entity: 'Payment',
      entityId: payment.id,
      details: { amount, isFull, reason: req.body.reason },
    });

    res.status(201).json({ success: true, data: refund });
  })
);

module.exports = router;
