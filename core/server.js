import express from 'express';
import helmet from 'helmet';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { loadDotEnvIfPresent } from './lib/env-file.js';
import { loadEnv, loadVenueConfig } from './lib/config.js';
import { createLogger } from './lib/log.js';
import { createPool, healthCheck } from './lib/db.js';
import { requestIdMiddleware } from './api/middleware/request-id.js';
import { requestLoggingMiddleware } from './api/middleware/logging.js';
import { errorHandlerMiddleware, notFoundMiddleware } from './api/middleware/error-handler.js';
import { createRouterFactory } from './api/router.js';
import { buildRateLimitTiers, rateLimitOverridesFromEnv } from './api/middleware/rate-limit.js';
import { createAuthAdapter } from './modules/customers/auth/index.js';
import { registerHealthRoute, registerReadyRoute } from './modules/ops/index.js';
import { createTimeService } from './lib/time.js';
import { createPaymentAdapter } from './modules/payments/adapter.js';
import { registerStripeWebhookRoute } from './api/webhooks/stripe.js';
import { registerTwilioStatusRoute } from './api/webhooks/twilio.js';
import { createEventBus } from './lib/events.js';
import { wireNotifications } from './modules/notify/index.js';
import { registerAdminRoutes } from './api/routes/admin.js';
import { registerCustomerBookingRoutes } from './api/routes/customer.js';
import { registerPublicRoutes } from './api/routes/public.js';
import { registerDevRoutes } from './api/routes/dev.js';
import { createBotCheck } from './lib/bot-check.js';
import { permissionsPolicyMiddleware, requireJsonBodyMiddleware, corsAllowlist } from './api/middleware/security.js';

loadDotEnvIfPresent();

export async function createServer(rawEnv = process.env) {
  const env = loadEnv(rawEnv); // throws and refuses to start on invalid config
  const { config: venueConfig, configHash } = loadVenueConfig(env.VENUE_SLUG);
  const logger = createLogger({ level: env.LOG_LEVEL });
  const pool = createPool({ connectionString: env.DATABASE_URL });
  const authAdapter = createAuthAdapter(env);
  const paymentAdapter = createPaymentAdapter(env);
  const rateLimitTiers = buildRateLimitTiers(rateLimitOverridesFromEnv(env));
  const time = createTimeService(venueConfig.venue.timezone);
  const bus = createEventBus();
  const paymentsCtx = { config: venueConfig, time, configHash, logger, bus };
  wireNotifications(bus, pool, paymentsCtx);

  const app = express();
  app.disable('x-powered-by');

  // Pipeline stages 1-3 (request-id, security headers, body-size limit) are
  // global — they don't vary per route. Stages 4-6 (rate limit, auth,
  // validation) are composed per-route by the router factory below.
  app.use(requestIdMiddleware());
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://js.stripe.com', 'https://www.gstatic.com'],
          frameSrc: ["'self'", 'https://js.stripe.com'],
          connectSrc: ["'self'", 'https://api.stripe.com', 'https://*.firebaseio.com', 'https://identitytoolkit.googleapis.com'],
          imgSrc: ["'self'", 'data:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          frameAncestors: ["'none'"],
        },
      },
      hsts: env.NODE_ENV === 'production',
    })
  );
  app.use(permissionsPolicyMiddleware());
  app.use(corsAllowlist(venueConfig.venue.domains, { allowLocalhost: env.NODE_ENV !== 'production' }).middleware());
  app.use(requestLoggingMiddleware(logger));
  // Stripe webhook signature verification needs the raw, untouched request
  // body (docs.stripe.com/webhooks: "Any manipulation to the raw body ...
  // causes the verification to fail"). Mounted on this exact path BEFORE
  // the global express.json() below; body-parser's own "already parsed"
  // flag (req._body) stops json() from touching it again afterwards.
  app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));
  // Twilio status callbacks are application/x-www-form-urlencoded, signed
  // over the parsed params (not a raw body) — see core/api/webhooks/twilio.js.
  app.use('/webhooks/twilio-status', express.urlencoded({ extended: false }));
  app.use(requireJsonBodyMiddleware());
  app.use(express.json({ limit: '100kb' }));

  // Admin SPA assets are static and carry no data; every byte of data they
  // show comes from /api/admin/* which is staff/admin-authenticated.
  // Customer flow (shared, themed), the venue's own theme + site, and shared
  // UI helpers. All static; the active venue is fixed by VENUE_SLUG.
  const webDir = (...p) => fileURLToPath(new URL(`./web/${p.join('/')}`, import.meta.url));
  const venueDir = (...p) => fileURLToPath(new URL(`../venues/${env.VENUE_SLUG}/${p.join('/')}`, import.meta.url));
  app.use('/app', express.static(webDir('app'), { index: 'index.html' }));
  app.use('/core-web', express.static(webDir('.')));
  app.use('/theme', express.static(venueDir('theme')));
  app.use('/', express.static(venueDir('site'), { index: 'index.html' }));
  app.use('/admin', express.static(fileURLToPath(new URL('./web/admin', import.meta.url)), { index: 'index.html' }));

  const routerFactory = createRouterFactory({ pool, authAdapter, rateLimitTiers });
  registerHealthRoute(routerFactory, pool);
  registerReadyRoute(routerFactory, pool, {
    allowlistIps: (env.READY_ALLOWLIST_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    connectionString: env.DATABASE_URL,
  });
  registerStripeWebhookRoute(routerFactory, { pool, ctx: paymentsCtx, adapter: paymentAdapter });
  registerTwilioStatusRoute(routerFactory, { pool, authToken: env.TWILIO_AUTH_TOKEN_FOR_CALLBACKS ?? env.TWILIO_AUTH_TOKEN });
  registerAdminRoutes(routerFactory, { pool, ctx: paymentsCtx, adapter: paymentAdapter });
  registerCustomerBookingRoutes(routerFactory, { pool, ctx: paymentsCtx, adapter: paymentAdapter, botCheck: createBotCheck(env) });
  registerDevRoutes(routerFactory, { pool, ctx: paymentsCtx, adapter: paymentAdapter, nodeEnv: env.NODE_ENV });
  registerPublicRoutes(routerFactory, {
    pool,
    ctx: paymentsCtx,
    clientConfig: {
      authAdapter: env.AUTH_ADAPTER,
      paymentsAdapter: env.PAYMENTS_ADAPTER,
      stripePublishableKey: env.STRIPE_PUBLISHABLE_KEY,
      firebaseWebConfig: env.FIREBASE_WEB_CONFIG ? JSON.parse(env.FIREBASE_WEB_CONFIG) : null,
    },
  });

  app.use(routerFactory.expressRouter);
  app.use(notFoundMiddleware());
  app.use(errorHandlerMiddleware());

  return { app, pool, logger, env, venueConfig, configHash, paymentAdapter, bus };
}

async function main() {
  const { app, pool, logger, env } = await createServer();

  const dbOk = await healthCheck(pool);
  if (!dbOk) {
    logger.error('database unreachable at boot');
    process.exit(1);
  }

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, venue: env.VENUE_SLUG, authAdapter: env.AUTH_ADAPTER }, 'server listening');
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'shutting down');
    server.close(() => {
      pool.end().then(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Only auto-start when run directly (not when imported by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Fatal error during boot:', err.message);
    process.exit(1);
  });
}
