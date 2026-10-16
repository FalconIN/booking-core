// The only place a pg Pool is constructed. server.js and worker.js always
// connect with DATABASE_URL (the least-privilege app role) — never with
// MIGRATE_DATABASE_URL, which exists only for scripts/migrate.mjs and
// scripts/setup-db-roles.mjs. Keeping that distinction here, rather than
// leaving it to callers, is what makes "the app process never runs DDL" true.

import pg from 'pg';

const { Pool } = pg;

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
