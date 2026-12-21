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

let cachedToken = null;
let tokenExpiresAt = 0;

async function getShiprocketToken() {
  if (!env.shiprocket.isConfigured) return null;
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;

  const res = await fetch(`${env.shiprocket.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: env.shiprocket.email,
      password: env.shiprocket.password,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.token) {
    throw ApiError.badRequest(data?.message || 'Shiprocket authentication failed');
  }
  cachedToken = data.token;
  tokenExpiresAt = Date.now() + 8 * 24 * 60 * 60 * 1000;
  return cachedToken;
}

async function srFetch(path, options = {}) {
  const token = await getShiprocketToken();
  const res = await fetch(`${env.shiprocket.baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json();
  if (!res.ok) throw ApiError.badRequest(data?.message || 'Shiprocket API error', data);
  return data;
}

const createShipmentSchema = z.object({
  orderId: z.string().min(1),
  courierId: z.string().optional(),
  courierName: z.string().optional(),
  weightKg: z.coerce.number().positive().optional().default(0.5),
});

// Public pincode serviceability & shipping rates check
router.get(
  '/serviceability',
  asyncHandler(async (req, res) => {
    const pincode = String(req.query.pincode || '').trim();
    const weight = Number(req.query.weight || 0.5);
    const cod = req.query.cod === 'true' ? 1 : 0;

    if (!/^\d{6}$/.test(pincode)) {
      throw ApiError.badRequest('Enter a valid 6-digit delivery pincode');
    }

    if (env.shiprocket.isConfigured) {
      const data = await srFetch(
        `/courier/serviceability/?pickup_postcode=${env.shiprocket.pickupPincode}&delivery_postcode=${pincode}&weight=${weight}&cod=${cod}`
      );
      return res.json({ success: true, data });
    }

    // Structured sandbox estimate when live Shiprocket credentials are not configured
    const estimatedDays = pincode.startsWith('4') || pincode.startsWith('1') ? 2 : 4;
    res.json({
      success: true,
      mode: 'sandbox',
      data: {
        serviceable: true,
        pincode,
        estimatedDays,
        codAvailable: true,
        couriers: [
          { courierId: 'SR-BLUEDART', courierName: 'BlueDart Express', rate: 79, etdDays: estimatedDays },
          { courierId: 'SR-DELHIVERY', courierName: 'Delhivery Air', rate: 69, etdDays: estimatedDays + 1 },
        ],
      },
    });
  })
);

// Admin: list shipments
router.get(
  '/',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const { status } = req.query;
    const where = status ? { status } : {};
    const [total, items] = await Promise.all([
      prisma.shipment.count({ where }),
      prisma.shipment.findMany({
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
              totalAmount: true,
              shippingAddress: true,
              customer: { include: { user: { select: { name: true, email: true } } } },
            },
          },
          events: { orderBy: { eventTime: 'desc' }, take: 5 },
        },
      }),
    ]);
    res.json({ success: true, data: paginatedResponse(items, total, page, limit) });
  })
);

// Admin: create shipment, assign AWB & generate label
router.post(
  '/create',
  authenticate,
  requireAdmin,
  validate(createShipmentSchema),
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findUnique({
      where: { id: req.body.orderId },
      include: { items: true, customer: { include: { user: true } }, shipment: true },
    });
    if (!order) throw ApiError.notFound('Order not found');
    if (order.shipment) return res.json({ success: true, data: order.shipment });

    let shiprocketOrderId = `SR-ORD-${Date.now()}`;
    let shiprocketShipmentId = `SR-SHP-${Date.now()}`;
    let awbCode = `AWB${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    let courierName = req.body.courierName || 'BlueDart Express';
    let labelUrl = null;
    let trackingUrl = `https://shiprocket.co/tracking/${awbCode}`;
    let shippingRate = Number(order.shippingAmount || 79);

    if (env.shiprocket.isConfigured) {
      const addr = order.shippingAddress;
      const srRes = await srFetch('/orders/create/adhoc', {
        method: 'POST',
        body: JSON.stringify({
          order_id: order.orderNumber,
          order_date: order.createdAt.toISOString().slice(0, 16).replace('T', ' '),
          pickup_location: env.shiprocket.pickupLocation,
          billing_customer_name: addr.fullName,
          billing_last_name: '',
          billing_address: addr.line1,
          billing_address_2: addr.line2 || '',
          billing_city: addr.city,
          billing_pincode: addr.pincode,
          billing_state: addr.state,
          billing_country: 'India',
          billing_email: order.customer.user.email,
          billing_phone: addr.phone,
          shipping_is_billing: true,
          order_items: order.items.map((i) => ({
            name: `${i.productName} - ${i.variantName}`,
            sku: i.sku,
            units: i.quantity,
            selling_price: Number(i.unitPrice),
          })),
          payment_method: order.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
          sub_total: Number(order.totalAmount),
          length: 20,
          breadth: 15,
          height: 10,
          weight: req.body.weightKg,
        }),
      });
      shiprocketOrderId = String(srRes.order_id);
      shiprocketShipmentId = String(srRes.shipment_id);
      if (srRes.awb_code) awbCode = srRes.awb_code;
    }

    const shipment = await prisma.$transaction(async (tx) => {
      const created = await tx.shipment.create({
        data: {
          orderId: order.id,
          shiprocketOrderId,
          shiprocketShipmentId,
          awbCode,
          courierId: req.body.courierId || 'SR-BLUEDART',
          courierName,
          status: 'AWB_ASSIGNED',
          shippingRate,
          labelUrl,
          trackingUrl,
          estimatedDelivery: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
          events: {
            create: {
              status: 'AWB_ASSIGNED',
              location: 'Mumbai Bakery Hub',
              description: `Shipment created with ${courierName} (AWB: ${awbCode})`,
            },
          },
        },
        include: { events: true },
      });

      await tx.order.update({
        where: { id: order.id },
        data: { status: 'PACKED' },
      });

      await tx.notification.create({
        data: {
          userId: order.customer.userId,
          title: `Shipment Created — ${order.orderNumber}`,
          message: `Your cookies are packed and assigned to ${courierName}. Tracking AWB: ${awbCode}.`,
          type: 'SHIPMENT',
          data: { orderId: order.id, awbCode },
        },
      });

      return created;
    });

    await logAudit({ req, action: 'CREATE_SHIPMENT', entity: 'Shipment', entityId: shipment.id, details: { orderId: order.id, awbCode } });
    res.status(201).json({ success: true, data: shipment });
  })
);

// Admin: schedule pickup
router.post(
  '/:id/pickup',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const shipment = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!shipment) throw ApiError.notFound('Shipment not found');

    if (env.shiprocket.isConfigured && shipment.shiprocketShipmentId) {
      await srFetch('/courier/generate/pickup', {
        method: 'POST',
        body: JSON.stringify({ shipment_id: [shipment.shiprocketShipmentId] }),
      });
    }

    const updated = await prisma.shipment.update({
      where: { id: shipment.id },
      data: {
        status: 'PICKUP_SCHEDULED',
        pickupScheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        events: {
          create: {
            status: 'PICKUP_SCHEDULED',
            location: 'Mumbai Bakery Hub',
            description: 'Courier pickup scheduled',
          },
        },
      },
      include: { events: { orderBy: { eventTime: 'desc' } } },
    });

    res.json({ success: true, data: updated });
  })
);

// Admin: cancel shipment
router.post(
  '/:id/cancel',
  authenticate,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const shipment = await prisma.shipment.findUnique({ where: { id: req.params.id } });
    if (!shipment) throw ApiError.notFound('Shipment not found');

    if (env.shiprocket.isConfigured && shipment.shiprocketOrderId) {
      await srFetch('/orders/cancel', {
        method: 'POST',
        body: JSON.stringify({ ids: [Number(shipment.shiprocketOrderId)] }),
      });
    }

    const updated = await prisma.shipment.update({
      where: { id: shipment.id },
      data: {
        status: 'CANCELLED',
        events: {
          create: {
            status: 'CANCELLED',
            description: 'Shipment cancelled by administrator',
          },
        },
      },
      include: { events: { orderBy: { eventTime: 'desc' } } },
    });

    res.json({ success: true, data: updated });
  })
);

// Track shipment by AWB code
router.get(
  '/track/:awb',
  asyncHandler(async (req, res) => {
    const shipment = await prisma.shipment.findUnique({
      where: { awbCode: req.params.awb.trim().toUpperCase() },
      include: {
        order: { select: { orderNumber: true, status: true, shippingAddress: true } },
        events: { orderBy: { eventTime: 'desc' } },
      },
    });
    if (!shipment) throw ApiError.notFound('Tracking number not found');
    res.json({ success: true, data: shipment });
  })
);

// Shiprocket tracking webhook
router.post(
  '/webhook',
  asyncHandler(async (req, res) => {
    const token = req.headers['x-api-key'] || req.headers['x-shiprocket-token'];
    if (env.shiprocket.webhookToken && token !== env.shiprocket.webhookToken) {
      throw ApiError.unauthorized('Invalid Shiprocket webhook token');
    }

    const awb = req.body?.awb || req.body?.awb_code;
    const statusText = String(req.body?.current_status || 'IN_TRANSIT').toUpperCase();
    if (!awb) return res.json({ success: true, ignored: true });

    const shipment = await prisma.shipment.findUnique({ where: { awbCode: awb } });
    if (!shipment) return res.json({ success: true, ignored: true });

    let mappedStatus = 'IN_TRANSIT';
    let orderStatus = 'SHIPPED';
    if (statusText.includes('DELIVERED')) {
      mappedStatus = 'DELIVERED';
      orderStatus = 'DELIVERED';
    } else if (statusText.includes('OUT FOR DELIVERY')) {
      mappedStatus = 'OUT_FOR_DELIVERY';
      orderStatus = 'OUT_FOR_DELIVERY';
    } else if (statusText.includes('CANCEL')) {
      mappedStatus = 'CANCELLED';
      orderStatus = 'CANCELLED';
    } else if (statusText.includes('RTO')) {
      mappedStatus = 'RTO_INITIATED';
      orderStatus = 'RETURNED';
    }

    await prisma.$transaction(async (tx) => {
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          status: mappedStatus,
          ...(mappedStatus === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
        },
      });
      await tx.shipmentEvent.create({
        data: {
          shipmentId: shipment.id,
          status: mappedStatus,
          location: req.body?.location || null,
          description: req.body?.activity || `Status updated to ${statusText}`,
        },
      });
      await tx.order.update({
        where: { id: shipment.orderId },
        data: { status: orderStatus },
      });
    });

    res.json({ success: true });
  })
);

module.exports = router;
