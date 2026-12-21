# CASA DELIGHTS — Backend API

Node.js, Express 5, PostgreSQL, Prisma ORM, JWT + Refresh Token Rotation, Razorpay & Shiprocket REST API.

## Commands
- `npm run dev` — Start development server on `http://localhost:5001`
- `npm start` — Start production server
- `npm run prisma:generate` — Regenerate Prisma client
- `npm run prisma:seed` — Seed database with demo catalog, users, orders & settings
- `npm test` — Run integration tests (`tests/api.test.js`)

## Environment
Copy `.env.example` to `.env` and configure PostgreSQL, JWT secrets, Razorpay, and Shiprocket credentials.
