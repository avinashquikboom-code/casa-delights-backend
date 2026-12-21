const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');

const router = express.Router();

const couponSchema = z.object({
  code: z.string().min(3).max(40).transform((v) => v.trim().toUpperCase()),
  description: z.string().max(300).optional().nullable(),
  discountType: z.enum(['PERCENTAGE', 'FIXED']).default('PERCENTAGE'),
  discountValue: z.coerce.number().positive(),
  minOrderValue: z.coerce.number().min(0).default(0),
  maxDiscount: z.coerce.number().positive().optional().nullable(),
  usageLimit: z.coerce.number().int().positive().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
  isActive: z.boolean().optional().default(true),
});

router.get(
  '/active',
  asyncHandler(async (_req, res) => {
    const coupons = await prisma.coupon.findMany({
      where: {
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        code: true,
        description: true,
        discountType: true,
        discountValue: true,
        minOrderValue: true,
        maxDiscount: true,
        expiresAt: true,
      },
    });
    res.json({ success: true, data: coupons });
  })
);

router.get(
  '/',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const coupons = await prisma.coupon.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: coupons });
  })
);

router.post(
  '/',
  authenticate,
  requireAdmin,
  validate(couponSchema),
  asyncHandler(async (req, res) => {
    const coupon = await prisma.coupon.create({
      data: {
        ...req.body,
        expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null,
      },
    });
    res.status(201).json({ success: true, data: coupon });
  })
);

router.patch(
  '/:id',
  authenticate,
  requireAdmin,
  validate(couponSchema.partial()),
  asyncHandler(async (req, res) => {
    const coupon = await prisma.coupon.update({
      where: { id: req.params.id },
      data: {
        ...req.body,
        ...(req.body.expiresAt !== undefined
          ? { expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null }
          : {}),
      },
    });
    res.json({ success: true, data: coupon });
  })
);

router.delete(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    await prisma.coupon.delete({ where: { id: req.params.id } });
    res.json({ success: true, message: 'Coupon deleted' });
  })
);

module.exports = router;
