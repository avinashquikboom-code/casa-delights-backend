const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');

const router = express.Router();

const bannerSchema = z.object({
  title: z.string().min(2).max(160),
  subtitle: z.string().max(400).optional().nullable(),
  ctaText: z.string().max(60).optional().nullable(),
  ctaLink: z.string().max(300).optional().nullable(),
  imageUrl: z.string().min(1),
  mobileUrl: z.string().optional().nullable(),
  placement: z.enum(['HERO', 'PROMO', 'CATEGORY', 'APP_HOME']).default('HERO'),
  sortOrder: z.coerce.number().int().default(0),
  isActive: z.boolean().optional().default(true),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { placement, all } = req.query;
    const where = {};
    if (all !== 'true') where.isActive = true;
    if (placement) where.placement = placement;
    const banners = await prisma.banner.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
    });
    res.json({ success: true, data: banners });
  })
);

router.post(
  '/',
  authenticate,
  requireAdmin,
  validate(bannerSchema),
  asyncHandler(async (req, res) => {
    const banner = await prisma.banner.create({ data: req.body });
    res.status(201).json({ success: true, data: banner });
  })
);

router.patch(
  '/:id',
  authenticate,
  requireAdmin,
  validate(bannerSchema.partial()),
  asyncHandler(async (req, res) => {
    const banner = await prisma.banner.update({ where: { id: req.params.id }, data: req.body });
    res.json({ success: true, data: banner });
  })
);

router.delete(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    await prisma.banner.delete({ where: { id: req.params.id } });
    res.json({ success: true, message: 'Banner deleted' });
  })
);

module.exports = router;
