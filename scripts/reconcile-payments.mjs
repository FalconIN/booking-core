#!/usr/bin/env node
// node scripts/reconcile-payments.mjs [--apply]
// Lists bookings whose paid_cents disagree with the payment provider's records.
// Dry-run by default: it never changes data without --apply.
// Uses DATABASE_URL, PAYMENTS_ADAPTER and Stripe keys from the environment (.env).
import { loadDotEnvIfPresent } from '../core/lib/env-file.js';
import { loadEnv } from '../core/lib/config.js';
import { createPool } from '../core/lib/db.js';
import { createPaymentAdapter } from '../core/modules/payments/adapter.js';
import { reconcilePayments } from '../core/modules/payments/reconcile.js';

loadDotEnvIfPresent();
const env = loadEnv(process.env);
const pool = createPool({ connectionString: env.DATABASE_URL });
try {
  const report = await reconcilePayments(pool, createPaymentAdapter(env), { apply: process.argv.includes('--apply') });
  console.log(report.applied ? 'APPLIED' : 'DRY RUN (pass --apply to correct paid_cents)');
  console.log(`checked ${report.checked} bookings; mismatches: ${report.mismatches.length}; lookup errors: ${report.errors.length}`);
  for (const m of report.mismatches) console.log(`  ${m.ref}: recorded ${m.recordedCents} cents, provider says ${m.providerCents} cents`);
  for (const e of report.errors) console.log(`  ${e.ref}: ${e.error}`);
  process.exitCode = report.mismatches.length || report.errors.length ? 1 : 0;
} finally {
  await pool.end();
}
