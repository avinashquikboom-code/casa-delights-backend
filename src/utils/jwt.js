const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const env = require('../config/env');

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const signAccessToken = (user) =>
  jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role?.name || user.roleName || 'CUSTOMER',
      customerId: user.customer?.id || null,
    },
    env.jwtAccessSecret,
    { expiresIn: env.jwtAccessExpiresIn }
  );

const signRefreshToken = (userId, family) =>
  jwt.sign({ sub: userId, family, type: 'refresh', jti: crypto.randomUUID() }, env.jwtRefreshSecret, {
    expiresIn: env.jwtRefreshExpiresIn,
  });

const verifyAccessToken = (token) => jwt.verify(token, env.jwtAccessSecret);
const verifyRefreshToken = (token) => jwt.verify(token, env.jwtRefreshSecret);

const refreshExpiryDate = () => {
  const days = 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
};

module.exports = {
  hashToken,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  refreshExpiryDate,
};
