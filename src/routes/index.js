const express = require('express');
const prisma = require('../config/prisma');
const authRoutes = require('../modules/auth/auth.routes');
const categoriesRoutes = require('../modules/categories/categories.routes');
const productsRoutes = require('../modules/products/products.routes');
const inventoryRoutes = require('../modules/inventory/inventory.routes');
const cartRoutes = require('../modules/cart/cart.routes');
const wishlistRoutes = require('../modules/wishlist/wishlist.routes');
const addressesRoutes = require('../modules/addresses/addresses.routes');
const ordersRoutes = require('../modules/orders/orders.routes');
const paymentsRoutes = require('../modules/payments/payments.routes');
const shipmentsRoutes = require('../modules/shipments/shipments.routes');
const couponsRoutes = require('../modules/coupons/coupons.routes');
const bannersRoutes = require('../modules/banners/banners.routes');
const reviewsRoutes = require('../modules/reviews/reviews.routes');
const adminRoutes = require('../modules/admin/admin.routes');

const router = express.Router();

router.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      success: true,
      service: 'casa-delights-api',
      status: 'healthy',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({ success: false, status: 'unhealthy', error: err.message });
  }
});

router.use('/auth', authRoutes);
router.use('/categories', categoriesRoutes);
router.use('/products', productsRoutes);
router.use('/inventory', inventoryRoutes);
router.use('/cart', cartRoutes);
router.use('/wishlist', wishlistRoutes);
router.use('/addresses', addressesRoutes);
router.use('/orders', ordersRoutes);
router.use('/payments', paymentsRoutes);
router.use('/shipments', shipmentsRoutes);
router.use('/coupons', couponsRoutes);
router.use('/banners', bannersRoutes);
router.use('/reviews', reviewsRoutes);
router.use('/', adminRoutes);

module.exports = router;
