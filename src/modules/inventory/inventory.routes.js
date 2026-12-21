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

const adjustSchema = z.object({
  change: z.coerce.number().int().refine((n) => n !== 0, 'Change must not be zero'),
  reason: z.string().min(2).max(200),
  lowStockThreshold: z.coerce.number().int().min(0).optional(),
});

router.get(
  '/',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const { lowStock, search } = req.query;

    const where = {};
    if (search) {
      where.variant = {
        OR: [
          { sku: { contains: search, mode: 'insensitive' } },
          { product: { name: { contains: search, mode: 'insensitive' } } },
        ],
      };
    }

    const [total, allRows] = await Promise.all([
      prisma.inventory.count({ where }),
      prisma.inventory.findMany({
        where,
        skip: lowStock === 'true' ? 0 : skip,
        take: lowStock === 'true' ? 200 : limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          variant: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  images: { where: { isPrimary: true }, take: 1 },
                },
              },
            },
          },
          logs: { take: 5, orderBy: { createdAt: 'desc' } },
        },
      }),
    ]);

    const items =
      lowStock === 'true' ? allRows.filter((r) => r.quantity - r.reservedQty <= r.lowStockThreshold) : allRows;

    res.json({
      success: true,
      data: paginatedResponse(items, lowStock === 'true' ? items.length : total, page, limit),
    });
  })
);

router.post(
  '/:variantId/adjust',
  authenticate,
  requireAdmin,
  validate(adjustSchema),
  asyncHandler(async (req, res) => {
    const { change, reason, lowStockThreshold } = req.body;
    const inv = await prisma.inventory.findUnique({ where: { variantId: req.params.variantId } });
    if (!inv) throw ApiError.notFound('Inventory record not found for variant');

    const newQty = inv.quantity + change;
    if (newQty < 0) throw ApiError.badRequest('Inventory quantity cannot drop below zero');

    const updated = await prisma.$transaction(async (tx) => {
      const record = await tx.inventory.update({
        where: { id: inv.id },
        data: {
          quantity: newQty,
          ...(lowStockThreshold !== undefined ? { lowStockThreshold } : {}),
        },
        include: { variant: { include: { product: true } } },
      });
      await tx.inventoryLog.create({
        data: {
          inventoryId: inv.id,
          change,
          reason,
          actorId: req.user.id,
        },
      });
      return record;
    });

    await logAudit({
      req,
      action: 'ADJUST_INVENTORY',
      entity: 'Inventory',
      entityId: updated.id,
      details: { variantId: req.params.variantId, change, reason, newQty },
    });

    res.json({ success: true, data: updated });
  })
);

module.exports = router;
