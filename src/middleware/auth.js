const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const { verifyAccessToken } = require('../utils/jwt');

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPS', 'SUPPORT']);

async function loadUserWithRole(userId) {
  return prisma.user.findUnique({
    where: { id: userId },
    include: {
      role: {
        include: {
          permissions: { include: { permission: true } },
        },
      },
      customer: true,
    },
  });
}

const authenticate = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) throw ApiError.unauthorized('Missing bearer token');

    const payload = verifyAccessToken(token);
    const user = await loadUserWithRole(payload.sub);
    if (!user || user.status !== 'ACTIVE') {
      throw ApiError.unauthorized('Account is inactive or not found');
    }

    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      role: user.role.name,
      permissions: user.role.permissions.map((rp) => rp.permission.code),
      customerId: user.customer?.id || null,
    };
    next();
  } catch (err) {
    if (err instanceof ApiError) return next(err);
    return next(ApiError.unauthorized('Invalid or expired access token'));
  }
};

const optionalAuth = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) return next();
    const payload = verifyAccessToken(token);
    const user = await loadUserWithRole(payload.sub);
    if (user && user.status === 'ACTIVE') {
      req.user = {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        role: user.role.name,
        permissions: user.role.permissions.map((rp) => rp.permission.code),
        customerId: user.customer?.id || null,
      };
    }
  } catch {
    // ignore invalid optional token
  }
  return next();
};

const requireAdmin = (req, res, next) => {
  if (!req.user) return next(ApiError.unauthorized());
  if (!ADMIN_ROLES.has(req.user.role)) {
    return next(ApiError.forbidden('Admin access required'));
  }
  return next();
};

const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!req.user) return next(ApiError.unauthorized());
  if (req.user.role === 'SUPER_ADMIN' || allowedRoles.includes(req.user.role)) {
    return next();
  }
  return next(ApiError.forbidden('Insufficient role privileges'));
};

const requirePermission = (...requiredPerms) => (req, res, next) => {
  if (!req.user) return next(ApiError.unauthorized());
  if (req.user.role === 'SUPER_ADMIN') return next();
  const hasAll = requiredPerms.every((p) => req.user.permissions.includes(p));
  if (!hasAll) return next(ApiError.forbidden('Missing required permission'));
  return next();
};

module.exports = { authenticate, optionalAuth, requireAdmin, requireRole, requirePermission, ADMIN_ROLES };
