const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');

const router = express.Router();

const categorySchema = z.object({
  name: z.string().min(2).max(120),
  slug: z.string().min(2).max(120),
  description: z.string().max(1000).optional().nullable(),
  imageUrl: z.string().max(500).optional().nullable(),
  parentId: z.string().optional().nullable(),
  sortOrder: z.number().int().optional().default(0),
  isActive: z.boolean().optional().default(true),
  isFeatured: z.boolean().optional().default(false),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const includeInactive = req.query.all === 'true';
    const categories = await prisma.category.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        _count: { select: { products: { where: { isActive: true } } } },
      },
    });
    res.json({ success: true, data: categories });
  })
);

router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const category = await prisma.category.findFirst({
      where: { OR: [{ slug: req.params.slug }, { id: req.params.slug }] },
      include: {
        products: {
          where: { isActive: true },
          include: {
            images: { orderBy: { sortOrder: 'asc' } },
            variants: { where: { isActive: true }, include: { inventory: true } },
          },
        },
      },
    });
    if (!category) throw ApiError.notFound('Category not found');
    res.json({ success: true, data: category });
  })
);

router.post(
  '/',
  authenticate,
  requireAdmin,
  validate(categorySchema),
  asyncHandler(async (req, res) => {
    const category = await prisma.category.create({ data: req.body });
    await logAudit({ req, action: 'CREATE_CATEGORY', entity: 'Category', entityId: category.id, details: { name: category.name } });
    res.status(201).json({ success: true, data: category });
  })
);

router.patch(
  '/:id',
  authenticate,
  requireAdmin,
  validate(categorySchema.partial()),
  asyncHandler(async (req, res) => {
    const category = await prisma.category.update({
      where: { id: req.params.id },
      data: req.body,
    });
    await logAudit({ req, action: 'UPDATE_CATEGORY', entity: 'Category', entityId: category.id, details: req.body });
    res.json({ success: true, data: category });
  })
);

router.delete(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const count = await prisma.product.count({ where: { categoryId: req.params.id } });
    if (count > 0) {
      throw ApiError.conflict(`Cannot delete category with ${count} linked products`);
    }
    await prisma.category.delete({ where: { id: req.params.id } });
    await logAudit({ req, action: 'DELETE_CATEGORY', entity: 'Category', entityId: req.params.id });
    res.json({ success: true, message: 'Category deleted' });
  })
);

module.exports = router;
