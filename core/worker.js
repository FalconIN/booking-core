// Background job runner. Safe to run more than one instance: every claim is
// a row lock (FOR UPDATE SKIP LOCKED), never in-memory state (hard rule 5).
//
// Phase 3 adds sweepExpiredHolds(); Phase 5 adds notify.sendDue().

import { pathToFileURL } from 'node:url';
import { loadDotEnvIfPresent } from './lib/env-file.js';
import { loadEnv, loadVenueConfig } from './lib/config.js';
import { createLogger } from './lib/log.js';
import { createPool, healthCheck } from './lib/db.js';
import { createTimeService } from './lib/time.js';
import { sweepExpiredHolds } from './modules/booking/holds.js';

loadDotEnvIfPresent();

const POLL_INTERVAL_MS = 5000;

export async function createWorker(rawEnv = process.env) {
  const env = loadEnv(rawEnv);
  const { config: venueConfig } = loadVenueConfig(env.VENUE_SLUG);
  const logger = createLogger({ level: env.LOG_LEVEL, name: 'booking-core-worker' });
  const pool = createPool({ connectionString: env.DATABASE_URL });
  const time = createTimeService(venueConfig.venue.timezone);

  let stopped = false;
  let timer = null;

  async function tick() {
    if (stopped) return;
    try {
      const expiredIds = await sweepExpiredHolds(pool, time);
      if (expiredIds.length > 0) logger.info({ count: expiredIds.length }, 'swept expired holds');
      // Phase 5: await notify.sendDue(pool);
    } catch (err) {
      logger.error({ err }, 'worker tick failed');
    } finally {
      if (!stopped) timer = setTimeout(tick, POLL_INTERVAL_MS);
    }
  }

  function start() {
    logger.info({ venue: env.VENUE_SLUG }, 'worker started');
    tick();
  }

  async function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    await pool.end();
  }

  return { start, stop, pool, logger, env, venueConfig };
}

async function main() {
  const worker = await createWorker();
  const dbOk = await healthCheck(worker.pool);
  if (!dbOk) {
    worker.logger.error('database unreachable at boot');
    process.exit(1);
  }
  worker.start();

  const shutdown = async (signal) => {
    worker.logger.info({ signal }, 'worker shutting down');
    await worker.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Fatal error during worker boot:', err.message);
    process.exit(1);
  });
}
