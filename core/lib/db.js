// The only place a pg Pool is constructed. server.js and worker.js always
// connect with DATABASE_URL (the least-privilege app role) — never with
// MIGRATE_DATABASE_URL, which exists only for scripts/migrate.mjs and
// scripts/setup-db-roles.mjs. Keeping that distinction here, rather than
// leaving it to callers, is what makes "the app process never runs DDL" true.

import pg from 'pg';

const { Pool } = pg;

// pg's default DATE (oid 1082) parser builds a JS Date from LOCAL
// calendar components, which is fine until something calls .toISOString()
// or any other UTC-based accessor on it — that silently shifts the
// calendar date by the server process's own UTC offset. On a server
// running in Pacific/Auckland (UTC+13), formatting a `bookings.local_date`
// value this way lands on the PREVIOUS day. This is exactly the class of
// bug hard rule 3 exists to prevent ("no raw Date offsets outside
// time.js") — simplest fix is to never let a DATE column become a Date
// object at all: return the raw 'YYYY-MM-DD' string pg already has.
pg.types.setTypeParser(1082, (value) => value);

export function createPool({ connectionString, max = 10 } = {}) {
  if (!connectionString) {
    throw new Error('createPool requires a connectionString (use env.DATABASE_URL, never MIGRATE_DATABASE_URL)');
  }
  const pool = new Pool({ connectionString, max });
  return pool;
}

// Runs `fn` with a single client inside BEGIN/COMMIT, rolling back on throw.
// Every multi-statement write in the codebase (holds, capacity checks,
// state transitions) goes through this, not ad-hoc client.query calls, so a
// partial failure can never leave rows in an inconsistent state.
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Advisory locks for capacity checks (BUILD.md 8.2: lock every consumed
// resource, in sorted order, to prevent deadlocks between concurrent
// bookings that touch overlapping resource sets).
export async function lockResourcesInOrder(client, resourceKeys) {
  const sorted = [...new Set(resourceKeys)].sort();
  for (const key of sorted) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
  }
}

export async function healthCheck(pool) {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
