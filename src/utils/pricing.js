const prisma = require('../config/prisma');

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function getShippingConfig() {
  const settings = await prisma.applicationSetting.findMany({
    where: { key: { in: ['free_shipping_threshold', 'default_shipping_fee', 'cod_enabled', 'cod_fee'] } },
  });
  const map = Object.fromEntries(settings.map((s) => [s.key, s.value]));
  return {
    freeShippingThreshold: Number(map.free_shipping_threshold ?? 999),
    defaultShippingFee: Number(map.default_shipping_fee ?? 79),
    codEnabled: map.cod_enabled !== undefined ? Boolean(map.cod_enabled) : true,
    codFee: Number(map.cod_fee ?? 0),
  };
}

async function calculateCouponDiscount(couponCode, subtotal) {
  if (!couponCode) return { discountAmount: 0, coupon: null, error: null };
  const normalized = String(couponCode).trim().toUpperCase();
  const coupon = await prisma.coupon.findUnique({ where: { code: normalized } });
  if (!coupon || !coupon.isActive) {
    return { discountAmount: 0, coupon: null, error: 'Invalid or inactive coupon code' };
  }
  const now = new Date();
  if (coupon.startsAt && now < coupon.startsAt) {
    return { discountAmount: 0, coupon: null, error: 'Coupon is not active yet' };
  }
  if (coupon.expiresAt && now > coupon.expiresAt) {
    return { discountAmount: 0, coupon: null, error: 'Coupon has expired' };
  }
  if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
    return { discountAmount: 0, coupon: null, error: 'Coupon usage limit reached' };
  }
  if (subtotal < Number(coupon.minOrderValue)) {
    return {
      discountAmount: 0,
      coupon: null,
      error: `Minimum order value of ₹${Number(coupon.minOrderValue).toFixed(0)} required`,
    };
  }
  let discount =
    coupon.discountType === 'PERCENTAGE'
      ? (subtotal * Number(coupon.discountValue)) / 100
      : Number(coupon.discountValue);
  if (coupon.maxDiscount && discount > Number(coupon.maxDiscount)) {
    discount = Number(coupon.maxDiscount);
  }
  discount = Math.min(round2(discount), round2(subtotal));
  return { discountAmount: discount, coupon, error: null };
}

async function calculateOrderTotals(items, couponCode = null, paymentMethod = 'RAZORPAY') {
  let subtotal = 0;
  let taxAmount = 0;

  const lineItems = items.map((item) => {
    const unitPrice = Number(item.variant.price);
    const qty = Number(item.quantity);
    const lineTotal = round2(unitPrice * qty);
    const taxPercent = Number(item.product.taxPercent ?? 5);
    const lineTax = round2((lineTotal * taxPercent) / (100 + taxPercent)); // GST-inclusive breakdown
    subtotal += lineTotal;
    taxAmount += lineTax;
    return {
      productId: item.productId,
      variantId: item.variantId,
      productName: item.product.name,
      variantName: item.variant.name,
      sku: item.variant.sku,
      imageUrl: item.product.images?.[0]?.url || null,
      unitPrice: round2(unitPrice),
      quantity: qty,
      taxPercent: round2(taxPercent),
      taxAmount: lineTax,
      totalPrice: lineTotal,
    };
  });

  subtotal = round2(subtotal);
  taxAmount = round2(taxAmount);

  const { discountAmount, coupon, error: couponError } = await calculateCouponDiscount(couponCode, subtotal);
  const shippingConfig = await getShippingConfig();
  const netAfterDiscount = Math.max(0, round2(subtotal - discountAmount));
  let shippingAmount = netAfterDiscount >= shippingConfig.freeShippingThreshold || netAfterDiscount === 0 ? 0 : shippingConfig.defaultShippingFee;
  if (paymentMethod === 'COD' && shippingConfig.codFee > 0 && netAfterDiscount > 0) {
    shippingAmount = round2(shippingAmount + shippingConfig.codFee);
  }
  const totalAmount = round2(netAfterDiscount + shippingAmount);

  return {
    lineItems,
    subtotal,
    discountAmount,
    shippingAmount,
    taxAmount,
    totalAmount,
    coupon,
    couponError,
    freeShippingThreshold: shippingConfig.freeShippingThreshold,
    codEnabled: shippingConfig.codEnabled,
  };
}

module.exports = { round2, getShippingConfig, calculateCouponDiscount, calculateOrderTotals };
