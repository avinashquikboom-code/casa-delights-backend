const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');

const router = express.Router();

const reviewSchema = z.object({
  productId: z.string().min(1),
  rating: z.coerce.number().int().min(1).max(5),
  title: z.string().max(120).optional().nullable(),
  comment: z.string().min(4).max(1000),
});

async function recomputeProductRating(productId) {
  const agg = await prisma.review.aggregate({
    where: { productId, isApproved: true },
    _avg: { rating: true },
    _count: { rating: true },
  });
  await prisma.product.update({
    where: { id: productId },
    data: {
      ratingAvg: Number((agg._avg.rating || 0).toFixed(2)),
      ratingCount: agg._count.rating || 0,
    },
  });
}

// Public featured testimonials
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { productId, featured, all } = req.query;
    const where = {};
    if (all !== 'true') where.isApproved = true;
    if (productId) where.productId = productId;
    if (featured === 'true') where.rating = { gte: 4 };

    const reviews = await prisma.review.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: {
        customer: { include: { user: { select: { name: true, avatarUrl: true } } } },
        product: { select: { id: true, name: true, slug: true } },
      },
    });
    res.json({ success: true, data: reviews });
  })
);

router.post(
  '/',
  authenticate,
  validate(reviewSchema),
  asyncHandler(async (req, res) => {
    let customerId = req.user.customerId;
    if (!customerId) {
      const c = await prisma.customer.create({ data: { userId: req.user.id } });
      customerId = c.id;
    }

    const bought = await prisma.orderItem.findFirst({
      where: {
        productId: req.body.productId,
        order: { customerId, status: { in: ['DELIVERED', 'SHIPPED', 'CONFIRMED'] } },
      },
    });

    const review = await prisma.review.upsert({
      where: { productId_customerId: { productId: req.body.productId, customerId } },
      update: {
        rating: req.body.rating,
        title: req.body.title || null,
        comment: req.body.comment,
        isVerified: Boolean(bought),
      },
      create: {
        productId: req.body.productId,
        customerId,
        rating: req.body.rating,
        title: req.body.title || null,
        comment: req.body.comment,
        isVerified: Boolean(bought),
      },
    });
    await recomputeProductRating(req.body.productId);
    res.status(201).json({ success: true, data: review });
  })
);

router.patch(
  '/:id/approve',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const review = await prisma.review.update({
      where: { id: req.params.id },
      data: { isApproved: Boolean(req.body.isApproved) },
    });
    await recomputeProductRating(review.productId);
    res.json({ success: true, data: review });
  })
);

router.delete(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const deleted = await prisma.review.delete({ where: { id: req.params.id } });
    await recomputeProductRating(deleted.productId);
    res.json({ success: true, message: 'Review deleted' });
  })
);

module.exports = router;
