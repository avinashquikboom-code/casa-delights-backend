const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
const app = require('../src/app');
const prisma = require('../src/config/prisma');

let server;
let baseUrl;
let adminToken;
let customerToken;
let refreshToken;
let testProduct;
let createdOrderId;

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      resolve();
    });
  });
});

test.after(async () => {
  if (createdOrderId) {
    await prisma.order.delete({ where: { id: createdOrderId } }).catch(() => {});
  }
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

async function api(path, { method = 'GET', body = null, token = null, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('Health check responds healthy with PostgreSQL connected', async () => {
  const { status, json } = await api('/health');
  assert.equal(status, 200);
  assert.equal(json.status, 'healthy');
});

test('Public catalog returns seeded categories and luxury products', async () => {
  const cats = await api('/categories');
  assert.equal(cats.status, 200);
  assert.ok(cats.json.data.length >= 4);

  const prods = await api('/products?bestseller=true');
  assert.equal(prods.status, 200);
  assert.ok(prods.json.data.items.length >= 4);
  testProduct = prods.json.data.items[0];
});

test('Admin login and protected analytics endpoint work', async () => {
  const login = await api('/auth/login', {
    method: 'POST',
    body: { email: 'admin@casadelights.in', password: 'CasaAdmin@2026' },
  });
  assert.equal(login.status, 200);
  adminToken = login.json.data.accessToken;

  const analytics = await api('/admin/analytics', { token: adminToken });
  assert.equal(analytics.status, 200);
  assert.ok(analytics.json.data.kpis.totalProducts >= 8);
});

test('Customer login, refresh rotation, cart, order creation (idempotent), Razorpay order & verify', async () => {
  const login = await api('/auth/login', {
    method: 'POST',
    body: { email: 'meera@casadelights.in', password: 'CasaGuest@2026' },
  });
  assert.equal(login.status, 200);
  customerToken = login.json.data.accessToken;
  refreshToken = login.json.data.refreshToken;

  // Customer should be blocked from admin analytics
  const forbidden = await api('/admin/analytics', { token: customerToken });
  assert.equal(forbidden.status, 403);

  // Refresh token rotation
  const refreshed = await api('/auth/refresh', { method: 'POST', body: { refreshToken } });
  assert.equal(refreshed.status, 200);
  assert.ok(refreshed.json.data.accessToken);
  customerToken = refreshed.json.data.accessToken;

  // Clear cart, add item, check subtotal
  await api('/cart', { method: 'DELETE', token: customerToken });
  const add = await api('/cart/items', {
    method: 'POST',
    token: customerToken,
    body: {
      productId: testProduct.id,
      variantId: testProduct.variants[0].id,
      quantity: 1,
    },
  });
  assert.equal(add.status, 201);
  assert.equal(add.json.data.itemCount, 1);

  // Idempotent order creation
  const idemKey = `test-idem-${Date.now()}`;
  const orderBody = {
    paymentMethod: 'RAZORPAY',
    shippingAddress: {
      fullName: 'Meera Nair',
      phone: '9820044556',
      line1: '1402 Sea Breeze Residency',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400050',
      country: 'India',
    },
  };
  const order1 = await api('/orders', {
    method: 'POST',
    token: customerToken,
    headers: { 'Idempotency-Key': idemKey },
    body: orderBody,
  });
  assert.equal(order1.status, 201);
  createdOrderId = order1.json.data.id;

  const order2 = await api('/orders', {
    method: 'POST',
    token: customerToken,
    headers: { 'Idempotency-Key': idemKey },
    body: orderBody,
  });
  assert.equal(order2.status, 200);
  assert.equal(order2.json.data.id, createdOrderId);
  assert.equal(order2.json.idempotentReplay, true);

  // Razorpay sandbox order + signature verify
  const rzpOrder = await api('/payments/razorpay/order', {
    method: 'POST',
    token: customerToken,
    body: { orderId: createdOrderId },
  });
  assert.equal(rzpOrder.status, 201);
  assert.ok(rzpOrder.json.data.razorpayOrderId);

  const verify = await api('/payments/razorpay/verify', {
    method: 'POST',
    token: customerToken,
    body: {
      orderId: createdOrderId,
      razorpayOrderId: rzpOrder.json.data.razorpayOrderId,
      razorpayPaymentId: `pay_test_${Date.now()}`,
      razorpaySignature: 'sandbox_sig_ok',
    },
  });
  assert.equal(verify.status, 200);
  assert.equal(verify.json.data.verified, true);
  assert.equal(verify.json.data.order.paymentStatus, 'CAPTURED');
});

test('Shiprocket pincode serviceability check returns couriers', async () => {
  const res = await api('/shipments/serviceability?pincode=400050&weight=0.5');
  assert.equal(res.status, 200);
  assert.equal(res.json.data.serviceable, true);
  assert.ok(res.json.data.couriers.length >= 1);
});
