const express = require('express');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, requireAdmin } = require('../../middleware/auth');
const { parsePagination, paginatedResponse } = require('../../utils/pagination');
const { logAudit } = require('../../middleware/audit');

const router = express.Router();

const variantInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(100),
  sku: z.string().min(2).max(60),
  weightGrams: z.coerce.number().int().positive().default(250),
  price: z.coerce.number().positive(),
  compareAtPrice: z.coerce.number().positive().optional().nullable(),
  stock: z.coerce.number().int().min(0).optional().default(50),
  lowStockThreshold: z.coerce.number().int().min(0).optional().default(10),
  isActive: z.boolean().optional().default(true),
});

const productCreateSchema = z.object({
  name: z.string().min(2).max(180),
  slug: z.string().min(2).max(180),
  shortDesc: z.string().max(400).optional().nullable(),
  description: z.string().min(5),
  ingredients: z.string().optional().nullable(),
  allergens: z.string().optional().nullable(),
  shelfLife: z.string().optional().nullable(),
  categoryId: z.string().min(1),
  basePrice: z.coerce.number().positive(),
  compareAtPrice: z.coerce.number().positive().optional().nullable(),
  taxPercent: z.coerce.number().min(0).max(28).optional().default(5),
  badge: z.string().max(50).optional().nullable(),
  isFeatured: z.boolean().optional().default(false),
  isBestseller: z.boolean().optional().default(false),
  isEggless: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
  images: z
    .array(
      z.object({
        url: z.string().min(1),
        altText: z.string().optional().nullable(),
        isPrimary: z.boolean().optional().default(false),
      })
    )
    .optional()
    .default([]),
  variants: z.array(variantInputSchema).min(1),
});

const productUpdateSchema = productCreateSchema.partial().omit({ variants: true }).extend({
  variants: z.array(variantInputSchema).optional(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 12, 100);
    const { search, category, featured, bestseller, eggless, minPrice, maxPrice, sort, all } = req.query;

    const where = {};
    if (all !== 'true') where.isActive = true;
    if (featured === 'true') where.isFeatured = true;
    if (bestseller === 'true') where.isBestseller = true;
    if (eggless === 'true') where.isEggless = true;
    if (category) {
      where.category = { OR: [{ slug: category }, { id: category }] };
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { shortDesc: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (minPrice || maxPrice) {
      where.basePrice = {};
      if (minPrice) where.basePrice.gte = Number(minPrice);
      if (maxPrice) where.basePrice.lte = Number(maxPrice);
    }

    let orderBy = { createdAt: 'desc' };
    if (sort === 'price_asc') orderBy = { basePrice: 'asc' };
    else if (sort === 'price_desc') orderBy = { basePrice: 'desc' };
    else if (sort === 'rating') orderBy = { ratingAvg: 'desc' };
    else if (sort === 'bestseller') orderBy = [{ isBestseller: 'desc' }, { ratingCount: 'desc' }];

    const [total, items] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
          variants: {
            where: all === 'true' ? {} : { isActive: true },
            orderBy: { price: 'asc' },
            include: { inventory: true },
          },
        },
      }),
    ]);

    res.json({ success: true, data: paginatedResponse(items, total, page, limit) });
  })
);

router.get(
  '/:slugOrId',
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findFirst({
      where: { OR: [{ slug: req.params.slugOrId }, { id: req.params.slugOrId }] },
      include: {
        category: true,
        images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
        variants: { orderBy: { price: 'asc' }, include: { inventory: true } },
        reviews: {
          where: { isApproved: true },
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: {
            customer: { include: { user: { select: { name: true, avatarUrl: true } } } },
          },
        },
      },
    });
    if (!product) throw ApiError.notFound('Product not found');
    res.json({ success: true, data: product });
  })
);

router.post(
  '/',
  authenticate,
  requireAdmin,
  validate(productCreateSchema),
  asyncHandler(async (req, res) => {
    const { images, variants, ...data } = req.body;
    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          ...data,
          images: {
            create: images.map((img, i) => ({
              url: img.url,
              altText: img.altText || data.name,
              isPrimary: img.isPrimary || i === 0,
              sortOrder: i,
            })),
          },
          variants: {
            create: variants.map((v) => ({
              name: v.name,
              sku: v.sku,
              weightGrams: v.weightGrams,
              price: v.price,
              compareAtPrice: v.compareAtPrice || null,
              isActive: v.isActive ?? true,
              inventory: {
                create: {
                  quantity: v.stock ?? 50,
                  lowStockThreshold: v.lowStockThreshold ?? 10,
                },
              },
            })),
          },
        },
        include: {
          category: true,
          images: true,
          variants: { include: { inventory: true } },
        },
      });
      return created;
    });

    await logAudit({ req, action: 'CREATE_PRODUCT', entity: 'Product', entityId: product.id, details: { name: product.name } });
    res.status(201).json({ success: true, data: product });
  })
);

router.patch(
  '/:id',
  authenticate,
  requireAdmin,
  validate(productUpdateSchema),
  asyncHandler(async (req, res) => {
    const { images, variants, ...data } = req.body;
    const existing = await prisma.product.findUnique({ where: { id: req.params.id } });
    if (!existing) throw ApiError.notFound('Product not found');

    const updated = await prisma.$transaction(async (tx) => {
      if (images) {
        await tx.productImage.deleteMany({ where: { productId: req.params.id } });
        await tx.productImage.createMany({
          data: images.map((img, i) => ({
            productId: req.params.id,
            url: img.url,
            altText: img.altText || existing.name,
            isPrimary: img.isPrimary || i === 0,
            sortOrder: i,
          })),
        });
      }

      if (variants && variants.length > 0) {
        for (const v of variants) {
          if (v.id) {
            await tx.productVariant.update({
              where: { id: v.id },
              data: {
                name: v.name,
                sku: v.sku,
                weightGrams: v.weightGrams,
                price: v.price,
                compareAtPrice: v.compareAtPrice || null,
                isActive: v.isActive ?? true,
              },
            });
            if (v.stock !== undefined) {
              await tx.inventory.upsert({
                where: { variantId: v.id },
                update: { quantity: v.stock, lowStockThreshold: v.lowStockThreshold ?? 10 },
                create: { variantId: v.id, quantity: v.stock, lowStockThreshold: v.lowStockThreshold ?? 10 },
              });
            }
          } else {
            await tx.productVariant.create({
              data: {
                productId: req.params.id,
                name: v.name,
                sku: v.sku,
                weightGrams: v.weightGrams,
                price: v.price,
                compareAtPrice: v.compareAtPrice || null,
                isActive: v.isActive ?? true,
                inventory: {
                  create: {
                    quantity: v.stock ?? 50,
                    lowStockThreshold: v.lowStockThreshold ?? 10,
                  },
                },
              },
            });
          }
        }
      }

      return tx.product.update({
        where: { id: req.params.id },
        data,
        include: {
          category: true,
          images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
          variants: { include: { inventory: true } },
        },
      });
    });

    await logAudit({ req, action: 'UPDATE_PRODUCT', entity: 'Product', entityId: updated.id, details: { name: updated.name } });
    res.json({ success: true, data: updated });
  })
);

router.delete(
  '/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    await prisma.product.update({ where: { id: req.params.id }, data: { isActive: false } });
    await logAudit({ req, action: 'ARCHIVE_PRODUCT', entity: 'Product', entityId: req.params.id });
    res.json({ success: true, message: 'Product archived successfully' });
  })
);

module.exports = router;
