#!/usr/bin/env node
// Runs pending migrations against MIGRATE_DATABASE_URL (the owner role).
// Never run this against a shared/production database by hand outside the
// documented deploy flow (RUNBOOK.md).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../core/db/migrate.js';
import { loadDotEnvIfPresent } from '../core/lib/env-file.js';

loadDotEnvIfPresent();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '..', 'core', 'db', 'migrations');

const target = process.argv.includes('--test') ? 'TEST_MIGRATE_DATABASE_URL' : 'MIGRATE_DATABASE_URL';
const connectionString = process.env[target];

if (!connectionString) {
  console.error(`Missing ${target} in environment. Set it in .env before running migrations.`);
  process.exit(1);
}

const result = await runMigrations({ connectionString, migrationsDir });
if (result.applied.length === 0) {
  console.log('No pending migrations. Already up to date.');
} else {
  console.log(`Applied ${result.applied.length} migration(s): ${result.applied.join(', ')}`);
}
