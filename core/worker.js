// Background job runner. Safe to run more than one instance: every claim is
// a row lock (FOR UPDATE SKIP LOCKED), never in-memory state (hard rule 5).
//
// Deliberately has no event bus of its own: notify.enqueue() happens in the
// web process (server.js), reacting to events there; this process only
// ever reads notifications_outbox back out, via the table — the durable,
// cross-process hand-off the outbox pattern exists for.

import { pathToFileURL } from 'node:url';
import { loadDotEnvIfPresent } from './lib/env-file.js';
import { loadEnv, loadVenueConfig } from './lib/config.js';
import { createLogger } from './lib/log.js';
import { createPool, healthCheck } from './lib/db.js';
import { createTimeService } from './lib/time.js';
import { sweepExpiredHolds } from './modules/booking/holds.js';
import { createNotifyAdapters } from './modules/notify/adapter.js';
import { sendDue, sendDueReminders } from './modules/notify/index.js';

loadDotEnvIfPresent();

const POLL_INTERVAL_MS = 5000;

export async function createWorker(rawEnv = process.env) {
  const env = loadEnv(rawEnv);
  const { config: venueConfig, configHash } = loadVenueConfig(env.VENUE_SLUG);
  const logger = createLogger({ level: env.LOG_LEVEL, name: 'booking-core-worker' });
  const pool = createPool({ connectionString: env.DATABASE_URL });
  const time = createTimeService(venueConfig.venue.timezone);
  const notifyAdapters = createNotifyAdapters(env);
  const notifyCtx = { config: venueConfig, time, configHash, logger };

  let stopped = false;
  let timer = null;

  async function tick() {
    if (stopped) return;
    try {
      const expiredIds = await sweepExpiredHolds(pool, time);
      if (expiredIds.length > 0) logger.info({ count: expiredIds.length }, 'swept expired holds');

      const reminderCount = await sendDueReminders(pool, notifyCtx);
      if (reminderCount > 0) logger.info({ count: reminderCount }, 'queued reminder notifications');

      const { sent, failed, claimed } = await sendDue(pool, notifyAdapters);
      if (claimed > 0) logger.info({ sent, failed, claimed }, 'processed outbox notifications');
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
