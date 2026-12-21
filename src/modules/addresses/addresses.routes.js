const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');

const router = express.Router();

const addressSchema = z.object({
  label: z.string().min(1).max(40).default('Home'),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(8).max(20),
  line1: z.string().min(4).max(250),
  line2: z.string().max(250).optional().nullable(),
  landmark: z.string().max(150).optional().nullable(),
  city: z.string().min(2).max(100),
  state: z.string().min(2).max(100),
  pincode: z.string().regex(/^\d{6}$/, 'Enter a valid 6-digit pincode'),
  country: z.string().default('India'),
  isDefault: z.boolean().optional().default(false),
});

async function ensureCustomerId(user) {
  if (user.customerId) return user.customerId;
  const existing = await prisma.customer.findUnique({ where: { userId: user.id } });
  if (existing) return existing.id;
  const created = await prisma.customer.create({ data: { userId: user.id } });
  return created.id;
}

router.get(
  '/',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const addresses = await prisma.address.findMany({
      where: { customerId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    res.json({ success: true, data: addresses });
  })
);

router.post(
  '/',
  authenticate,
  validate(addressSchema),
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const existingCount = await prisma.address.count({ where: { customerId } });
    const makeDefault = req.body.isDefault || existingCount === 0;

    const address = await prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.address.updateMany({ where: { customerId }, data: { isDefault: false } });
      }
      return tx.address.create({
        data: { ...req.body, customerId, isDefault: makeDefault },
      });
    });

    res.status(201).json({ success: true, data: address });
  })
);

router.patch(
  '/:id',
  authenticate,
  validate(addressSchema.partial()),
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const existing = await prisma.address.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.customerId !== customerId) {
      throw ApiError.notFound('Address not found');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (req.body.isDefault) {
        await tx.address.updateMany({ where: { customerId }, data: { isDefault: false } });
      }
      return tx.address.update({ where: { id: req.params.id }, data: req.body });
    });

    res.json({ success: true, data: updated });
  })
);

router.delete(
  '/:id',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const existing = await prisma.address.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.customerId !== customerId) {
      throw ApiError.notFound('Address not found');
    }
    await prisma.address.delete({ where: { id: req.params.id } });
    res.json({ success: true, message: 'Address deleted' });
  })
);

module.exports = router;
