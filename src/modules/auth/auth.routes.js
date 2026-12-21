const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const prisma = require('../../config/prisma');
const ApiError = require('../../utils/apiError');
const asyncHandler = require('../../utils/asyncHandler');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { authLimiter } = require('../../middleware/rateLimiter');
const { logAudit } = require('../../middleware/audit');
const {
  hashToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  refreshExpiryDate,
} = require('../../utils/jwt');

const router = express.Router();

const registerSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().min(8).max(20).optional(),
  password: z.string().min(8).max(100),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const otpSendSchema = z.object({
  identifier: z.string().min(6).max(120),
  purpose: z.enum(['LOGIN', 'VERIFY_PHONE', 'RESET']).optional().default('LOGIN'),
});

const otpVerifySchema = z.object({
  identifier: z.string().min(6).max(120),
  code: z.string().length(6),
  name: z.string().min(2).max(120).optional(),
  purpose: z.enum(['LOGIN', 'VERIFY_PHONE', 'RESET']).optional().default('LOGIN'),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const updateProfileSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  phone: z.string().min(8).max(20).optional(),
  avatarUrl: z.string().url().optional().nullable(),
  fcmToken: z.string().max(500).optional().nullable(),
});

async function issueSession(user, req, family = crypto.randomUUID()) {
  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user.id, family);
  await prisma.refreshToken.create({
    data: {
      tokenHash: hashToken(refreshToken),
      userId: user.id,
      family,
      userAgent: req.headers['user-agent'] || null,
      ipAddress: req.ip || null,
      expiresAt: refreshExpiryDate(),
    },
  });
  return { accessToken, refreshToken };
}

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    avatarUrl: user.avatarUrl,
    status: user.status,
    role: user.role?.name || 'CUSTOMER',
    permissions: user.role?.permissions?.map((rp) => rp.permission.code) || [],
    customerId: user.customer?.id || null,
    loyaltyPoints: user.customer?.loyaltyPoints ?? 0,
    createdAt: user.createdAt,
  };
}

router.post(
  '/register',
  authLimiter,
  validate(registerSchema),
  asyncHandler(async (req, res) => {
    const { name, email, phone, password } = req.body;
    const normalizedEmail = email.toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) throw ApiError.conflict('An account with this email already exists');

    if (phone) {
      const existingPhone = await prisma.user.findUnique({ where: { phone } });
      if (existingPhone) throw ApiError.conflict('An account with this phone number already exists');
    }

    let customerRole = await prisma.role.findUnique({ where: { name: 'CUSTOMER' } });
    if (!customerRole) {
      customerRole = await prisma.role.create({
        data: { name: 'CUSTOMER', description: 'Storefront customer', isSystem: true },
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: {
        name,
        email: normalizedEmail,
        phone: phone || null,
        passwordHash,
        roleId: customerRole.id,
        customer: { create: {} },
      },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        customer: true,
      },
    });

    const tokens = await issueSession(user, req);
    await logAudit({ req, userId: user.id, action: 'REGISTER', entity: 'User', entityId: user.id });

    res.status(201).json({
      success: true,
      data: { user: sanitizeUser(user), ...tokens },
    });
  })
);

router.post(
  '/login',
  authLimiter,
  validate(loginSchema),
  asyncHandler(async (req, res) => {
    const normalizedEmail = req.body.email.toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        customer: true,
      },
    });
    if (!user) throw ApiError.unauthorized('Invalid email or password');
    if (user.status !== 'ACTIVE') throw ApiError.forbidden('Account is suspended or inactive');

    const ok = await bcrypt.compare(req.body.password, user.passwordHash);
    if (!ok) throw ApiError.unauthorized('Invalid email or password');

    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const tokens = await issueSession(user, req);
    await logAudit({ req, userId: user.id, action: 'LOGIN', entity: 'User', entityId: user.id });

    res.json({
      success: true,
      data: { user: sanitizeUser(user), ...tokens },
    });
  })
);

router.post(
  '/otp/send',
  authLimiter,
  validate(otpSendSchema),
  asyncHandler(async (req, res) => {
    const { identifier, purpose } = req.body;
    const isDev = process.env.NODE_ENV !== 'production';
    const code = isDev ? '123456' : String(crypto.randomInt(100000, 999999));

    await prisma.otpVerification.create({
      data: {
        identifier: identifier.trim().toLowerCase(),
        codeHash: hashToken(code),
        purpose,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    res.json({
      success: true,
      message: 'OTP sent successfully',
      ...(isDev ? { devOtp: code } : {}),
    });
  })
);

router.post(
  '/otp/verify',
  authLimiter,
  validate(otpVerifySchema),
  asyncHandler(async (req, res) => {
    const identifier = req.body.identifier.trim().toLowerCase();
    const { code, purpose, name } = req.body;

    const record = await prisma.otpVerification.findFirst({
      where: { identifier, purpose, verifiedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    if (!record || record.expiresAt < new Date()) {
      throw ApiError.badRequest('OTP expired or not found');
    }
    if (record.attempts >= 5) {
      throw ApiError.badRequest('Maximum OTP attempts exceeded. Request a new OTP.');
    }
    if (record.codeHash !== hashToken(code)) {
      await prisma.otpVerification.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      throw ApiError.badRequest('Invalid OTP code');
    }

    await prisma.otpVerification.update({
      where: { id: record.id },
      data: { verifiedAt: new Date() },
    });

    const isEmail = identifier.includes('@');
    let user = await prisma.user.findFirst({
      where: isEmail ? { email: identifier } : { phone: identifier },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        customer: true,
      },
    });

    if (!user) {
      let customerRole = await prisma.role.findUnique({ where: { name: 'CUSTOMER' } });
      if (!customerRole) {
        customerRole = await prisma.role.create({
          data: { name: 'CUSTOMER', description: 'Storefront customer', isSystem: true },
        });
      }
      const placeholderEmail = isEmail ? identifier : `${identifier.replace(/\D/g, '')}@phone.casadelights.in`;
      user = await prisma.user.create({
        data: {
          name: name || 'Casa Guest',
          email: placeholderEmail,
          phone: isEmail ? null : identifier,
          passwordHash: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10),
          roleId: customerRole.id,
          customer: { create: {} },
        },
        include: {
          role: { include: { permissions: { include: { permission: true } } } },
          customer: true,
        },
      });
    }

    const tokens = await issueSession(user, req);
    res.json({
      success: true,
      data: { user: sanitizeUser(user), ...tokens },
    });
  })
);

router.post(
  '/refresh',
  validate(refreshSchema),
  asyncHandler(async (req, res) => {
    const incomingHash = hashToken(req.body.refreshToken);
    let payload;
    try {
      payload = verifyRefreshToken(req.body.refreshToken);
    } catch {
      throw ApiError.unauthorized('Invalid or expired refresh token');
    }

    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash: incomingHash },
    });

    if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
      // Token reuse protection: revoke entire family if reused
      if (stored?.family) {
        await prisma.refreshToken.updateMany({
          where: { family: stored.family },
          data: { revokedAt: new Date() },
        });
      }
      throw ApiError.unauthorized('Refresh token revoked or expired');
    }

    await prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        customer: true,
      },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw ApiError.unauthorized('Account unavailable');
    }

    const tokens = await issueSession(user, req, stored.family);
    res.json({
      success: true,
      data: { user: sanitizeUser(user), ...tokens },
    });
  })
);

router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const { refreshToken } = req.body || {};
    if (refreshToken) {
      await prisma.refreshToken.updateMany({
        where: { tokenHash: hashToken(refreshToken) },
        data: { revokedAt: new Date() },
      });
    }
    res.json({ success: true, message: 'Logged out successfully' });
  })
);

router.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        customer: true,
      },
    });
    res.json({ success: true, data: sanitizeUser(user) });
  })
);

router.patch(
  '/me',
  authenticate,
  validate(updateProfileSchema),
  asyncHandler(async (req, res) => {
    const { name, phone, avatarUrl, fcmToken } = req.body;
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(avatarUrl !== undefined ? { avatarUrl } : {}),
      },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        customer: true,
      },
    });

    if (fcmToken !== undefined && user.customer) {
      await prisma.customer.update({
        where: { id: user.customer.id },
        data: { fcmToken },
      });
    }

    res.json({ success: true, data: sanitizeUser(user) });
  })
);

module.exports = router;
