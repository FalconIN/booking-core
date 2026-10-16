#!/usr/bin/env node
// Demo data: fake customers and bookings so the admin dashboard looks alive.
// Clearly fake (name "Demo ...", email @example.invalid, notes start "[DEMO]")
// and impossible to run when NODE_ENV=production. Run against a throwaway or
// dev database, never one holding real bookings.
//   node scripts/seed.mjs [--count=12]
import { loadDotEnvIfPresent } from '../core/lib/env-file.js';

loadDotEnvIfPresent();
if (process.env.NODE_ENV === 'production') {
  console.error('seed.mjs refuses to run when NODE_ENV=production');
  process.exit(1);
}

const { loadEnv, loadVenueConfig } = await import('../core/lib/config.js');
const { createPool } = await import('../core/lib/db.js');
const { createTimeService } = await import('../core/lib/time.js');
const { createBooking, listAvailability } = await import('../core/modules/booking/index.js');
const { recordImportedPayment } = await import('../core/modules/payments/index.js');
const { finalizeImportedBooking } = await import('../core/modules/booking/index.js');

const env = loadEnv(process.env);
if (env.NODE_ENV === 'production') { console.error('seed.mjs refuses to run when NODE_ENV=production'); process.exit(1); }
const countArg = process.argv.find((a) => a.startsWith('--count='));
const wanted = countArg ? Number(countArg.slice('--count='.length)) : 12;

const { config, configHash } = loadVenueConfig(env.VENUE_SLUG);
const time = createTimeService(config.venue.timezone);
const ctx = { config, configHash, time };
const pool = createPool({ connectionString: env.DATABASE_URL });
const FIRST = ['Ari', 'Bella', 'Cam', 'Dana', 'Eli', 'Fern', 'Gus', 'Hana', 'Ivy', 'Jack'];
const actor = { uid: 'seed-script', role: 'admin' };

try {
  const start = time.utcToLocal(time.now()).localDate;
  let made = 0;
  for (let day = 0; day < 60 && made < wanted; day += 1) {
    const localDate = new Date(Date.parse(`${start}T00:00:00Z`) + day * 86_400_000).toISOString().slice(0, 10);
    for (const pkg of config.packages) {
      if (made >= wanted) break;
      const slots = await listAvailability(pool, ctx, { packageKey: pkg.key, localDate, guestsTotal: pkg.guests.min });
      if (!slots.length) continue;
      const n = made + 1;
      const customer = { name: `Demo ${FIRST[n % FIRST.length]} ${n}`, email: `demo${n}-${Date.now()}@example.invalid`, phone: `021555${String(1000 + n)}` };
      try {
        const { booking } = await createBooking(pool, ctx, {
          source: 'admin', packageKey: pkg.key, localDate, localStart: slots[0].localStart,
          guests: { adults: Math.max(pkg.guests.min, 2), children: 0 }, notes: '[DEMO] seeded booking', noExpiry: true, customer,
        }, actor);
        if (n % 3 !== 0) {
          await recordImportedPayment(pool, { bookingId: booking.id, amountCents: booking.total_cents });
          await finalizeImportedBooking(pool, booking.id);
        }
        made += 1;
      } catch (err) {
        console.warn(`skipped ${localDate} ${pkg.key}: ${err.message}`);
      }
    }
  }
  console.log(`seeded ${made} demo bookings for ${config.venue.name} (every third left unpaid so the dashboard has items needing attention)`);
} finally {
  await pool.end();
}
