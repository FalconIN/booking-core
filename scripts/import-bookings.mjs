#!/usr/bin/env node
// node scripts/import-bookings.mjs --file=<csv> --map=<mapping.json> [--apply]
// Dry-run by default: prints what would be created, what would be skipped and
// why, and every validation error with its CSV row number. Nothing is written
// without --apply. Re-running the same file creates nothing new.
// Uses DATABASE_URL and VENUE_SLUG from the environment (.env).
import { readFileSync } from 'node:fs';
import { loadDotEnvIfPresent } from '../core/lib/env-file.js';
import { loadEnv, loadVenueConfig } from '../core/lib/config.js';
import { createPool } from '../core/lib/db.js';
import { createTimeService } from '../core/lib/time.js';
import { MappingSchema, importBookings } from '../core/modules/import/index.js';

loadDotEnvIfPresent();
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.length ? v.join('=') : true]; }));
if (!args.file || !args.map || args.file === true || args.map === true) {
  console.error('usage: node scripts/import-bookings.mjs --file=<csv> --map=<mapping.json> [--apply]');
  process.exit(2);
}

const env = loadEnv(process.env);
const { config, configHash } = loadVenueConfig(env.VENUE_SLUG);
const mapping = MappingSchema.parse(JSON.parse(readFileSync(args.map, 'utf8')));
const pool = createPool({ connectionString: env.DATABASE_URL });
const ctx = { config, configHash, time: createTimeService(config.venue.timezone) };

try {
  const report = await importBookings(pool, ctx, { csvText: readFileSync(args.file, 'utf8'), mapping, apply: args.apply === true, actor: { uid: 'import-script', role: 'admin' } });
  console.log(report.applied ? 'APPLIED' : 'DRY RUN (nothing written; pass --apply to import)');
  console.log(`${report.applied ? 'created' : 'would create'}: ${report.created.length}`);
  for (const c of report.created) console.log(`  row ${c.row}: ${c.externalRef}${c.ref ? ` -> ${c.ref}` : ''}`);
  console.log(`skipped: ${report.skipped.length}`);
  for (const s of report.skipped) console.log(`  row ${s.row}: ${s.externalRef} (${s.reason})`);
  console.log(`errors: ${report.errors.length}`);
  for (const e of report.errors) console.log(`  row ${e.row}: ${e.errors.join('; ')}`);
  process.exitCode = report.errors.length ? 1 : 0;
} finally {
  await pool.end();
}
