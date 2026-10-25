// Spins up a real Express app wired exactly like server.js (router factory
// + admin/customer routes), but against an in-memory venue config built by
// the test, rather than a real venues/<slug>/venue.json file on disk — the
// same "custom ctx, no real file" pattern every other Phase 3+ integration
// test already uses.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { requestIdMiddleware } from '../../core/api/middleware/request-id.js';
import { errorHandlerMiddleware, notFoundMiddleware } from '../../core/api/middleware/error-handler.js';
import { createRouterFactory } from '../../core/api/router.js';
import { buildRateLimitTiers } from '../../core/api/middleware/rate-limit.js';
import { createDevAuthAdapter, encodeDevToken } from '../../core/modules/customers/auth/dev-adapter.js';
import { createEventBus } from '../../core/lib/events.js';
import { registerAdminRoutes } from '../../core/api/routes/admin.js';
import { registerDevRoutes } from '../../core/api/routes/dev.js';
import { registerPublicRoutes } from '../../core/api/routes/public.js';
import { registerCustomerBookingRoutes } from '../../core/api/routes/customer.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';

export async function startAdminApp({ pool, ctx }) {
  const authAdapter = createDevAuthAdapter({ nodeEnv: 'test' });
  // Every tier is lifted: the whole suite shares one IP (127.0.0.1), so the
  // real per-IP defaults (global 120/min, payment 20/min) would throttle later
  // tests and surface as unrelated 429s. Rate limiting itself is covered by its
  // own tests, which set the limits they need explicitly.
  const rateLimitTiers = buildRateLimitTiers({
    global: { windowSec: 60, limit: 100000 },
    admin: { windowSec: 60, limit: 10000 },
    hold: { windowSec: 60, limit: 10000 },
    auth: { windowSec: 60, limit: 10000 },
    payment: { windowSec: 60, limit: 10000 },
  });
  const routerFactory = createRouterFactory({ pool, authAdapter, rateLimitTiers });
  const bus = createEventBus();
  const fullCtx = { ...ctx, bus };
  const adapter = createFakePaymentAdapter();

  registerAdminRoutes(routerFactory, { pool, ctx: fullCtx, adapter });
  registerCustomerBookingRoutes(routerFactory, { pool, ctx: fullCtx, adapter, rateLimitTiers });
  registerPublicRoutes(routerFactory, { pool, ctx: fullCtx });
  registerDevRoutes(routerFactory, { pool, ctx: fullCtx, adapter, nodeEnv: 'test' });

  const app = express();
  app.use(requestIdMiddleware());
  app.use(express.json({ limit: '100kb' }));
  app.use(routerFactory.expressRouter);
  app.use(notFoundMiddleware());
  app.use(errorHandlerMiddleware());

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl, bus, adapter, close: () => new Promise((resolve) => server.close(resolve)) };
}

export function tokenFor({ uid = randomUUID(), role, email = null }) {
  return encodeDevToken({ uid, email, role });
}

export function authHeaders(token) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}
