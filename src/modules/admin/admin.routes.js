const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const env = require('../../config/env');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate, optionalAuth, requireAdmin } = require('../../middleware/auth');
const { parsePagination, paginatedResponse } = require('../../utils/pagination');
const { logAudit } = require('../../middleware/audit');

const router = express.Router();

// ==========================================
// PUBLIC SETTINGS & NEWSLETTER & SUPPORT
// ==========================================

router.get(
  '/settings/public',
  asyncHandler(async (_req, res) => {
    const settings = await prisma.applicationSetting.findMany({ where: { isPublic: true } });
    const data = Object.fromEntries(settings.map((s) => [s.key, s.value]));
    res.json({ success: true, data });
  })
);

router.post(
  '/newsletter',
  validate(z.object({ email: z.string().email() })),
  asyncHandler(async (req, res) => {
    const email = req.body.email.toLowerCase();
    const sub = await prisma.newsletterSubscriber.upsert({
      where: { email },
      update: { isActive: true },
      create: { email },
    });
    res.status(201).json({ success: true, message: 'Welcome to Casa Delights!', data: sub });
  })
);

router.post(
  '/support',
  optionalAuth,
  validate(
    z.object({
      name: z.string().min(2).max(120),
      email: z.string().email(),
      subject: z.string().min(3).max(200),
      message: z.string().min(10).max(2000),
    })
  ),
  asyncHandler(async (req, res) => {
    const ticket = await prisma.supportTicket.create({
      data: {
        ...req.body,
        customerId: req.user?.customerId || null,
      },
    });
    res.status(201).json({ success: true, data: ticket });
  })
);

// ==========================================
// USER NOTIFICATIONS
// ==========================================

router.get(
  '/notifications/my',
  authenticate,
  asyncHandler(async (req, res) => {
    const items = await prisma.notification.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    res.json({ success: true, data: items });
  })
);

router.patch(
  '/notifications/:id/read',
  authenticate,
  asyncHandler(async (req, res) => {
    await prisma.notification.updateMany({
      where: { id: req.params.id, userId: req.user.id },
      data: { isRead: true },
    });
    res.json({ success: true });
  })
);

// ==========================================
// ADMIN ANALYTICS & REPORTS
// ==========================================

router.get(
  '/admin/analytics',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
      totalOrders,
      pendingOrders,
      totalCustomers,
      totalProducts,
      revenueAgg,
      ordersByStatus,
      recentOrders,
      lowStockAll,
      topItems,
    ] = await Promise.all([
      prisma.order.count(),
      prisma.order.count({ where: { status: { in: ['PENDING', 'CONFIRMED', 'PREPARING'] } } }),
      prisma.customer.count(),
      prisma.product.count({ where: { isActive: true } }),
      prisma.order.aggregate({
        where: { status: { notIn: ['CANCELLED', 'REFUNDED'] } },
        _sum: { totalAmount: true },
        _avg: { totalAmount: true },
      }),
      prisma.order.groupBy({ by: ['status'], _count: { status: true } }),
      prisma.order.findMany({
        where: { createdAt: { gte: thirtyDaysAgo }, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
        select: { createdAt: true, totalAmount: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.inventory.findMany({
        include: { variant: { include: { product: { select: { name: true } } } } },
      }),
      prisma.orderItem.groupBy({
        by: ['productName'],
        _sum: { quantity: true, totalPrice: true },
        orderBy: { _sum: { totalPrice: 'desc' } },
        take: 5,
      }),
    ]);

    const dailyMap = {};
    for (const o of recentOrders) {
      const day = o.createdAt.toISOString().slice(0, 10);
      dailyMap[day] = (dailyMap[day] || 0) + Number(o.totalAmount);
    }
    const salesSeries = Object.entries(dailyMap).map(([date, revenue]) => ({
      date: date.slice(5),
      revenue: Math.round(revenue),
    }));

    const lowStockCount = lowStockAll.filter((r) => r.quantity - r.reservedQty <= r.lowStockThreshold).length;

    res.json({
      success: true,
      data: {
        kpis: {
          totalRevenue: Number(revenueAgg._sum.totalAmount || 0),
          avgOrderValue: Number(revenueAgg._avg.totalAmount || 0),
          totalOrders,
          pendingOrders,
          totalCustomers,
          totalProducts,
          lowStockCount,
        },
        salesSeries,
        ordersByStatus: ordersByStatus.map((s) => ({ status: s.status, count: s._count.status })),
        topProducts: topItems.map((t) => ({
          name: t.productName,
          units: t._sum.quantity || 0,
          revenue: Number(t._sum.totalPrice || 0),
        })),
        integrations: {
          razorpayConfigured: env.razorpay.isConfigured,
          shiprocketConfigured: env.shiprocket.isConfigured,
          databaseConnected: true,
        },
      },
    });
  })
);

// ==========================================
// ADMIN CUSTOMERS
// ==========================================

router.get(
  '/admin/customers',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const { search } = req.query;
    const where = search
      ? {
          user: {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
            ],
          },
        }
      : {};

    const [total, items] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true } },
          orders: { select: { totalAmount: true, status: true } },
          _count: { select: { addresses: true, orders: true } },
        },
      }),
    ]);

    const enriched = items.map((c) => ({
      ...c,
      totalSpent: c.orders
        .filter((o) => o.status !== 'CANCELLED')
        .reduce((sum, o) => sum + Number(o.totalAmount), 0),
    }));

    res.json({ success: true, data: paginatedResponse(enriched, total, page, limit) });
  })
);

// ==========================================
// ADMIN USERS & ROLES
// ==========================================

router.get(
  '/admin/roles',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const roles = await prisma.role.findMany({
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: roles });
  })
);

router.get(
  '/admin/users',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        status: true,
        lastLoginAt: true,
        createdAt: true,
        role: { select: { id: true, name: true } },
      },
    });
    res.json({ success: true, data: users });
  })
);

router.post(
  '/admin/users',
  authenticate,
  requireAdmin,
  validate(
    z.object({
      name: z.string().min(2),
      email: z.string().email(),
      phone: z.string().optional().nullable(),
      password: z.string().min(8),
      roleId: z.string().min(1),
    })
  ),
  asyncHandler(async (req, res) => {
    const passwordHash = await bcrypt.hash(req.body.password, 12);
    const user = await prisma.user.create({
      data: {
        name: req.body.name,
        email: req.body.email.toLowerCase(),
        phone: req.body.phone || null,
        passwordHash,
        roleId: req.body.roleId,
      },
      select: { id: true, name: true, email: true, status: true, role: true },
    });
    await logAudit({ req, action: 'CREATE_USER', entity: 'User', entityId: user.id });
    res.status(201).json({ success: true, data: user });
  })
);

// ==========================================
// ADMIN MARKETING CAMPAIGNS
// ==========================================

router.get(
  '/admin/campaigns',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const items = await prisma.campaign.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: items });
  })
);

router.post(
  '/admin/campaigns',
  authenticate,
  requireAdmin,
  validate(
    z.object({
      name: z.string().min(2),
      channel: z.enum(['EMAIL', 'PUSH', 'WHATSAPP', 'SMS']).default('EMAIL'),
      subject: z.string().optional().nullable(),
      content: z.string().min(5),
      audience: z.string().default('ALL_CUSTOMERS'),
      status: z.enum(['DRAFT', 'SCHEDULED', 'SENT']).default('DRAFT'),
    })
  ),
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.create({ data: req.body });
    res.status(201).json({ success: true, data: campaign });
  })
);

// ==========================================
// ADMIN SUPPORT & NOTIFICATIONS
// ==========================================

router.get(
  '/admin/support',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const tickets = await prisma.supportTicket.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: tickets });
  })
);

router.patch(
  '/admin/support/:id',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ticket = await prisma.supportTicket.update({
      where: { id: req.params.id },
      data: {
        ...(req.body.status ? { status: req.body.status } : {}),
        ...(req.body.reply !== undefined ? { reply: req.body.reply } : {}),
      },
    });
    res.json({ success: true, data: ticket });
  })
);

router.get(
  '/admin/notifications',
  authenticate,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const items = await prisma.notification.findMany({
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: { user: { select: { name: true, email: true } } },
    });
    res.json({ success: true, data: items });
  })
);

router.post(
  '/admin/notifications/broadcast',
  authenticate,
  requireAdmin,
  validate(z.object({ title: z.string().min(2), message: z.string().min(4), type: z.enum(['PROMO', 'SYSTEM']).default('PROMO') })),
  asyncHandler(async (req, res) => {
    const customers = await prisma.customer.findMany({ select: { userId: true } });
    await prisma.notification.createMany({
      data: customers.map((c) => ({
        userId: c.userId,
        title: req.body.title,
        message: req.body.message,
        type: req.body.type,
      })),
    });
    res.status(201).json({ success: true, message: `Broadcast sent to ${customers.length} customers` });
  })
);

// ==========================================
// ADMIN SETTINGS & AUDIT LOGS
// ==========================================

router.get(
  '/admin/settings',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const where = req.query.group ? { group: req.query.group } : {};
    const settings = await prisma.applicationSetting.findMany({ where, orderBy: [{ group: 'asc' }, { key: 'asc' }] });
    res.json({ success: true, data: settings });
  })
);

router.put(
  '/admin/settings',
  authenticate,
  requireAdmin,
  validate(
    z.object({
      settings: z.array(
        z.object({
          key: z.string().min(1),
          value: z.any(),
          group: z.string().default('general'),
          isPublic: z.boolean().optional().default(false),
        })
      ),
    })
  ),
  asyncHandler(async (req, res) => {
    for (const s of req.body.settings) {
      await prisma.applicationSetting.upsert({
        where: { key: s.key },
        update: { value: s.value, group: s.group, isPublic: s.isPublic },
        create: { key: s.key, value: s.value, group: s.group, isPublic: s.isPublic },
      });
    }
    await logAudit({ req, action: 'UPDATE_SETTINGS', entity: 'ApplicationSetting', details: { count: req.body.settings.length } });
    const updated = await prisma.applicationSetting.findMany({ orderBy: [{ group: 'asc' }, { key: 'asc' }] });
    res.json({ success: true, data: updated });
  })
);

router.get(
  '/admin/audit-logs',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 30, 100);
    const { entity, action } = req.query;
    const where = {};
    if (entity) where.entity = entity;
    if (action) where.action = { contains: action, mode: 'insensitive' };

    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { user: { select: { name: true, email: true, role: { select: { name: true } } } } },
      }),
    ]);

    res.json({ success: true, data: paginatedResponse(items, total, page, limit) });
  })
);

module.exports = router;
