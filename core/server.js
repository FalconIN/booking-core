import express from 'express';
import helmet from 'helmet';
import { pathToFileURL } from 'node:url';
import { loadDotEnvIfPresent } from './lib/env-file.js';
import { loadEnv, loadVenueConfig } from './lib/config.js';
import { createLogger } from './lib/log.js';
import { createPool, healthCheck } from './lib/db.js';
import { requestIdMiddleware } from './api/middleware/request-id.js';
import { requestLoggingMiddleware } from './api/middleware/logging.js';
import { errorHandlerMiddleware, notFoundMiddleware } from './api/middleware/error-handler.js';
import { createRouterFactory } from './api/router.js';
import { buildRateLimitTiers } from './api/middleware/rate-limit.js';
import { createAuthAdapter } from './modules/customers/auth/index.js';
import { registerHealthRoute, registerReadyRoute } from './modules/ops/index.js';

loadDotEnvIfPresent();

export async function createServer(rawEnv = process.env) {
  const env = loadEnv(rawEnv); // throws and refuses to start on invalid config
  const { config: venueConfig, configHash } = loadVenueConfig(env.VENUE_SLUG);
  const logger = createLogger({ level: env.LOG_LEVEL });
  const pool = createPool({ connectionString: env.DATABASE_URL });
  const authAdapter = createAuthAdapter(env);
  const rateLimitTiers = buildRateLimitTiers();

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
  app.use(requestLoggingMiddleware(logger));
  app.use(express.json({ limit: '100kb' }));

  const routerFactory = createRouterFactory({ pool, authAdapter, rateLimitTiers });
  registerHealthRoute(routerFactory, pool);
  registerReadyRoute(routerFactory, pool, {
    allowlistIps: (env.READY_ALLOWLIST_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    connectionString: env.DATABASE_URL,
  });

  app.use(routerFactory.expressRouter);
  app.use(notFoundMiddleware());
  app.use(errorHandlerMiddleware());

  return { app, pool, logger, env, venueConfig, configHash };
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
