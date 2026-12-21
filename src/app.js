const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./config/env');
const apiRoutes = require('./routes');
const { apiLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const app = express();

app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || env.corsOrigins.includes(origin) || !env.isProd) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'x-razorpay-signature', 'x-shiprocket-token'],
  })
);

app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      // Preserve raw body for HMAC webhook verification
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(env.isProd ? 'combined' : 'dev'));
}

app.use('/api', apiLimiter);
app.use('/api/v1', apiRoutes);

app.get('/', (_req, res) => {
  res.json({
    brand: 'CASA DELIGHTS',
    message: 'Artisanal Bakery E-commerce REST API',
    version: '1.0.0',
    docs: '/api/v1/health',
  });
});

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
