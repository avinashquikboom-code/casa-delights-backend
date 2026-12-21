// Shared REST API endpoint paths for CASA DELIGHTS Backend, Website, Admin & Mobile
const API_VERSION = '/api/v1';

const ENDPOINTS = {
  HEALTH: `${API_VERSION}/health`,
  AUTH: {
    REGISTER: `${API_VERSION}/auth/register`,
    LOGIN: `${API_VERSION}/auth/login`,
    OTP_SEND: `${API_VERSION}/auth/otp/send`,
    OTP_VERIFY: `${API_VERSION}/auth/otp/verify`,
    REFRESH: `${API_VERSION}/auth/refresh`,
    LOGOUT: `${API_VERSION}/auth/logout`,
    ME: `${API_VERSION}/auth/me`,
  },
  CATEGORIES: `${API_VERSION}/categories`,
  PRODUCTS: `${API_VERSION}/products`,
  INVENTORY: `${API_VERSION}/inventory`,
  CART: `${API_VERSION}/cart`,
  WISHLIST: `${API_VERSION}/wishlist`,
  ADDRESSES: `${API_VERSION}/addresses`,
  ORDERS: `${API_VERSION}/orders`,
  PAYMENTS: {
    BASE: `${API_VERSION}/payments`,
    RAZORPAY_ORDER: `${API_VERSION}/payments/razorpay/order`,
    RAZORPAY_VERIFY: `${API_VERSION}/payments/razorpay/verify`,
    RAZORPAY_WEBHOOK: `${API_VERSION}/payments/razorpay/webhook`,
  },
  SHIPMENTS: {
    BASE: `${API_VERSION}/shipments`,
    SERVICEABILITY: `${API_VERSION}/shipments/serviceability`,
    CREATE: `${API_VERSION}/shipments/create`,
    WEBHOOK: `${API_VERSION}/shipments/webhook`,
  },
  COUPONS: `${API_VERSION}/coupons`,
  BANNERS: `${API_VERSION}/banners`,
  REVIEWS: `${API_VERSION}/reviews`,
  ADMIN: {
    ANALYTICS: `${API_VERSION}/admin/analytics`,
    CUSTOMERS: `${API_VERSION}/admin/customers`,
    USERS: `${API_VERSION}/admin/users`,
    ROLES: `${API_VERSION}/admin/roles`,
    CAMPAIGNS: `${API_VERSION}/admin/campaigns`,
    SUPPORT: `${API_VERSION}/admin/support`,
    SETTINGS: `${API_VERSION}/admin/settings`,
    AUDIT_LOGS: `${API_VERSION}/admin/audit-logs`,
  },
};

module.exports = { API_VERSION, ENDPOINTS };
