import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMigrationStatus } from '../../db/migrate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '..', '..', 'db', 'migrations');

// GET /health: SELECT 1, nothing else exposed (no versions, no details).
// An uptime monitor checks for the keyword "ok" in the body.
export function registerHealthRoute(router, pool) {
  router.get('/health', { auth: 'public' }, async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).send('ok');
    } catch {
      res.status(503).send('unavailable');
    }
  });
}

// GET /ready: internal-only via IP allowlist, additionally verifies
// migrations are current.
export function registerReadyRoute(router, pool, { allowlistIps = [], connectionString } = {}) {
  router.get('/ready', { auth: 'public' }, async (req, res) => {
    const callerIp = req.ip;
    if (!allowlistIps.includes(callerIp)) {
      res.status(404).send('not found');
      return;
    }
    try {
      const status = await getMigrationStatus({ connectionString, migrationsDir });
      if (!status.upToDate) {
        res.status(503).json({ ready: false, pending: status.pending });
        return;
      }
      res.status(200).json({ ready: true });
    } catch {
      res.status(503).json({ ready: false });
    }
  });
}
