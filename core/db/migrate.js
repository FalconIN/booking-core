// Tiny migration runner (~60 lines, per BUILD.md §3: "no ORM"). Applies every
// *.sql file in core/db/migrations in filename order that isn't already
// recorded in schema_migrations, each inside its own transaction.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Client } = pg;

export async function runMigrations({ connectionString, migrationsDir, logger = console }) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const { rows } = await client.query('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.version));

    const toApply = files.filter((f) => !applied.has(f));
    for (const file of toApply) {
      const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
      const logFn = logger.info ?? logger.log;
      logFn?.call(logger, `applying migration ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${file} failed: ${err.message}`, { cause: err });
      }
    }
    return { applied: toApply, alreadyApplied: [...applied] };
  } finally {
    await client.end();
  }
}

export async function getMigrationStatus({ connectionString, migrationsDir }) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const exists = await client.query(`SELECT to_regclass('schema_migrations') as t`);
    if (!exists.rows[0].t) return { upToDate: false, pending: readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')) };
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const { rows } = await client.query('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.version));
    const pending = files.filter((f) => !applied.has(f));
    return { upToDate: pending.length === 0, pending };
  } finally {
    await client.end();
  }
}
