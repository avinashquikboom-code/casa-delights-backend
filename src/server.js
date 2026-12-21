const app = require('./app');
const env = require('./config/env');
const prisma = require('./config/prisma');

const server = app.listen(env.port, () => {
  console.log(`🍪 CASA DELIGHTS API running on http://localhost:${env.port} (${env.nodeEnv})`);
  console.log(`   Razorpay:   ${env.razorpay.isConfigured ? 'LIVE/TEST KEYS LOADED' : 'SANDBOX MODE (set keys in .env)'}`);
  console.log(`   Shiprocket: ${env.shiprocket.isConfigured ? 'CREDENTIALS LOADED' : 'SANDBOX MODE (set credentials in .env)'}`);
});

async function shutdown(signal) {
  console.log(`\nReceived ${signal}. Closing server gracefully...`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
