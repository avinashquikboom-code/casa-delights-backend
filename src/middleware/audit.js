const prisma = require('../config/prisma');

async function logAudit({ req = null, userId = null, action, entity, entityId = null, details = null }) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: userId || req?.user?.id || null,
        action,
        entity,
        entityId: entityId ? String(entityId) : null,
        details: details || undefined,
        ipAddress: req?.ip || req?.headers?.['x-forwarded-for'] || null,
      },
    });
  } catch (err) {
    console.warn('[AUDIT] Failed to write audit log:', err.message);
  }
}

module.exports = { logAudit };
