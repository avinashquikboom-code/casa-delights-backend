const express = require('express');
const prisma = require('../../config/prisma');
const asyncHandler = require('../../utils/asyncHandler');
const { authenticate } = require('../../middleware/auth');

const router = express.Router();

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
    const items = await prisma.wishlist.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      include: {
        product: {
          include: {
            category: { select: { name: true, slug: true } },
            images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 1 },
            variants: { where: { isActive: true }, orderBy: { price: 'asc' }, include: { inventory: true } },
          },
        },
      },
    });
    res.json({ success: true, data: items });
  })
);

router.post(
  '/:productId',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    const item = await prisma.wishlist.upsert({
      where: { customerId_productId: { customerId, productId: req.params.productId } },
      update: {},
      create: { customerId, productId: req.params.productId },
    });
    res.status(201).json({ success: true, data: item });
  })
);

router.delete(
  '/:productId',
  authenticate,
  asyncHandler(async (req, res) => {
    const customerId = await ensureCustomerId(req.user);
    await prisma.wishlist.deleteMany({
      where: { customerId, productId: req.params.productId },
    });
    res.json({ success: true, message: 'Removed from wishlist' });
  })
);

module.exports = router;
