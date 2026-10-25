#!/usr/bin/env node
// Demo data: a fortnight of plausible bookings so the admin dashboard can be
// shown to a venue owner without the data itself undermining it.
//
// Everything here is derived from the venue's own config — the packages, their
// pricing models, their ticket tiers and bundles, which of them take a deposit,
// and which block the whole venue. There are no venue names or package keys in
// this file (hard rule 1), so it produces sensible data for any venue.
//
// It still refuses to run when NODE_ENV=production, and it only ever talks to
// the database the environment points at. Run it against a throwaway or dev
// database, never one holding real bookings.
//
//   node scripts/seed.mjs [--days=14] [--clean]
//
// --clean empties this database's bookings, customers, payments and blocks
// first, so a reseed replaces the demo rather than piling another one on top.
import { loadDotEnvIfPresent } from '../core/lib/env-file.js';

loadDotEnvIfPresent();
if (process.env.NODE_ENV === 'production') {
  console.error('seed.mjs refuses to run when NODE_ENV=production');
  process.exit(1);
}

const { loadEnv, loadVenueConfig } = await import('../core/lib/config.js');
const { createPool, withTransaction } = await import('../core/lib/db.js');
const { createTimeService } = await import('../core/lib/time.js');
const {
  createBooking, listAvailability, cancelBooking, markNoShow, completeBooking,
  confirmBookingByStaff, markArrived,
} = await import('../core/modules/booking/index.js');
const { recordManualPayment, createRefund } = await import('../core/modules/payments/index.js');
// Seeded payments are all manual (cash/EFTPOS at the desk), so a refund of one
// never reaches a provider; the fake adapter is here only to satisfy the
// signature, and is never called for a manual payment.
const { createFakePaymentAdapter } = await import('../core/modules/payments/fake-adapter.js');
const paymentsAdapter = createFakePaymentAdapter();
const { updateOwnProfile } = await import('../core/modules/customers/index.js');
const { createBlock } = await import('../core/modules/admin/blocks.js');

const env = loadEnv(process.env);
if (env.NODE_ENV === 'production') { console.error('seed.mjs refuses to run when NODE_ENV=production'); process.exit(1); }

const arg = (name, fallback) => {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  return found ? Number(found.slice(name.length + 3)) : fallback;
};
const DAYS = arg('days', 14);
const CLEAN = process.argv.includes('--clean');

const { config, configHash } = loadVenueConfig(env.VENUE_SLUG);
const time = createTimeService(config.venue.timezone);
const ctx = { config, configHash, time };
const pool = createPool({ connectionString: env.DATABASE_URL });
const actor = { uid: 'seed-script', role: 'admin' };

// --- people -----------------------------------------------------------------
// Ordinary New Zealand names, so the demo reads like a customer list rather
// than a test fixture. Emails use example.co.nz, which is reserved for
// documentation and can never reach a real inbox.
const FIRST = [
  'Aroha', 'Ben', 'Charlotte', 'Daniel', 'Emily', 'Finn', 'Grace', 'Hemi', 'Isla', 'Jack',
  'Kiri', 'Liam', 'Maia', 'Nikau', 'Olivia', 'Pania', 'Quinn', 'Ruby', 'Sione', 'Tama',
  'Ana', 'Beth', 'Cory', 'Danielle', 'Ethan', 'Freya', 'George', 'Huia', 'Ivy', 'James',
];
const LAST = [
  'Anderson', 'Brown', 'Campbell', 'Davies', 'Edwards', 'Fraser', 'Graham', 'Harris',
  'Ihaka', 'Jones', 'Kahu', 'Lawson', 'Mitchell', 'Ngata', 'O\'Brien', 'Patel', 'Reid',
  'Smith', 'Taylor', 'Wallace', 'Walker', 'Whitiora', 'Young', 'Clarke', 'Nguyen',
];

// A small deterministic PRNG, so a reseed gives the same demo twice: a
// screenshot taken yesterday still matches the data today.
let seedState = 20261025;
const rnd = () => {
  seedState = (seedState * 1664525 + 1013904223) % 4294967296;
  return seedState / 4294967296;
};
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const chance = (p) => rnd() < p;

let personNo = 0;
function person() {
  personNo += 1;
  const first = pick(FIRST);
  const last = pick(LAST);
  const handle = `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, '');
  return {
    name: `${first} ${last}`,
    email: `${handle}${personNo}@example.co.nz`,
    phone: `021 ${String(200 + (personNo % 800))} ${String(1000 + personNo * 7).slice(-4)}`,
  };
}

// --- what a booking of each package looks like -------------------------------
const isExclusive = (pkg) => (pkg.consumes ?? []).some((c) => c.units === 'all');
const takesDeposit = (pkg) => Boolean(pkg.deposit);

// A plausible ticket selection for a ticket_tiers package, built from whatever
// tiers and bundles the venue actually defined. Groups that look like a family
// buy the bundle when there is one; everyone else buys singles across the tiers.
function ticketSelection(pkg) {
  const { tiers, bundles = [] } = pkg.pricing;
  const adultTiers = tiers.filter((t) => t.counts_as === 'adult');
  const childTiers = tiers.filter((t) => t.counts_as === 'child');
  const maxGuests = Math.min(pkg.guests.max, 8);

  if (bundles.length > 0 && chance(0.3)) {
    const bundle = pick(bundles);
    const compositionIndex = Math.floor(rnd() * bundle.compositions.length);
    return { bundles: [{ bundleKey: bundle.key, compositionIndex, quantity: 1 }] };
  }

  // The cheaper adult tiers (a concession, say) sell less often than the standard one.
  const adultTier = adultTiers.length > 1 && chance(0.25)
    ? adultTiers.reduce((a, b) => (a.price_cents <= b.price_cents ? a : b))
    : adultTiers.reduce((a, b) => (a.price_cents >= b.price_cents ? a : b));

  const adults = 1 + Math.floor(rnd() * 3);
  const children = childTiers.length && chance(0.45) ? 1 + Math.floor(rnd() * 3) : 0;
  const total = Math.min(maxGuests, Math.max(pkg.guests.min, adults + children));
  const kids = Math.min(children, Math.max(0, total - 1));

  const tickets = [{ tierKey: adultTier.key, quantity: total - kids }];
  if (kids > 0) tickets.push({ tierKey: pick(childTiers).key, quantity: kids });
  return { tickets };
}

function headcountFor(pkg) {
  if (pkg.pricing.model === 'ticket_tiers') return ticketSelection(pkg);
  // A group package: somewhere sensible inside its own guest limits.
  const span = Math.max(1, Math.min(pkg.guests.max, pkg.guests.min + 14) - pkg.guests.min);
  return { guests: { adults: pkg.guests.min + Math.floor(rnd() * span), children: 0 } };
}

// Group bookings collect a few extra details at the desk; the free-text note is
// the one every venue has.
const NOTES = [
  'Coming by bus, may be 10 minutes late.',
  'One player uses a walking frame.',
  'Please keep two lanes together if you can.',
  'Celebrating a birthday — cake will arrive at reception.',
  'Office team, two are vegetarian for the food order.',
  null, null, null,
];

const localDateIn = (days) => {
  const base = time.utcToLocal(time.now()).localDate;
  return new Date(Date.parse(`${base}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
};

async function clean() {
  if (!env.MIGRATE_DATABASE_URL) {
    console.error('--clean needs MIGRATE_DATABASE_URL (the app role cannot delete customers)');
    process.exit(1);
  }
  const owner = createPool({ connectionString: env.MIGRATE_DATABASE_URL });
  try {
    // Order matters: children before parents. TRUNCATE ... CASCADE would also
    // work but would silently reach tables this script did not write.
    await owner.query(`
      DELETE FROM refunds;
      DELETE FROM payments;
      DELETE FROM booking_items;
      DELETE FROM booking_consumption;
      DELETE FROM audit_log;
      DELETE FROM notifications_outbox;
      DELETE FROM idempotency_keys;
      DELETE FROM bookings;
      DELETE FROM customers;
      DELETE FROM blocks;
    `);
    console.log('cleaned: bookings, customers, payments, blocks and their audit trail');
  } finally {
    await owner.end();
  }
}

try {
  if (CLEAN) await clean();

  const made = [];
  const refused = [];
  const byDate = new Map(); // localDate -> [{ startMin, endMin }] so the block can avoid them

  for (let day = 0; day < DAYS; day += 1) {
    const localDate = localDateIn(day);

    // What the venue is actually offering today, asked once per package. An
    // exclusive package has to be placed BEFORE the others: it consumes the
    // whole venue, so once a single round is on the books it can never fit.
    const offering = [];
    for (const pkg of config.packages) {
      const slots = await listAvailability(pool, ctx, { packageKey: pkg.key, localDate, guestsTotal: pkg.guests.min });
      if (slots.length) offering.push({ pkg, slots });
    }
    offering.sort((a, b) => Number(isExclusive(b.pkg)) - Number(isExclusive(a.pkg)));

    // A day on which ONLY exclusive packages are offered is a day the venue
    // keeps for private hire — so that is where private hire actually goes.
    const privateHireDay = offering.length > 0 && offering.every((o) => isExclusive(o.pkg));

    for (const { pkg, slots } of offering) {
      const exclusive = isExclusive(pkg);
      const wanted = exclusive ? (chance(privateHireDay ? 0.5 : 0.04) ? 1 : 0)
        : takesDeposit(pkg) ? (chance(0.35) ? 1 : 0)
        : 2 + Math.floor(rnd() * 4);
      if (wanted === 0) continue;

      for (let i = 0; i < wanted; i += 1) {
        const slot = slots[Math.floor(rnd() * slots.length)];
        const customer = person();
        // A real venue's bookings come from both the website and the desk, and
        // the Source column shows it. A web booking must be created BY the
        // customer (createBooking refuses otherwise), so it gets its own
        // customer-role actor and then fills in the name and phone the way
        // requestHold does for a real one.
        const viaWeb = !takesDeposit(pkg) && chance(0.6);
        const bookingActor = viaWeb
          ? { uid: `seed-web-${personNo}`, role: 'customer', email: customer.email }
          : actor;
        try {
          const { booking } = await createBooking(pool, ctx, {
            source: viaWeb ? 'web' : 'admin',
            packageKey: pkg.key,
            localDate,
            localStart: slot.localStart,
            ...headcountFor(pkg),
            notes: takesDeposit(pkg) ? pick(NOTES) : (chance(0.15) ? pick(NOTES) : null),
            noExpiry: true,
            ...(viaWeb ? {} : { customer }),
          }, bookingActor);
          if (viaWeb) await updateOwnProfile(pool, booking.customer_id, customer);

          made.push({ booking, pkg, localDate, day });
          const startMin = Number(slot.localStart.slice(0, 2)) * 60 + Number(slot.localStart.slice(3, 5));
          if (!byDate.has(localDate)) byDate.set(localDate, []);
          byDate.get(localDate).push({ startMin, endMin: startMin + pkg.duration_min });
        } catch (err) {
          // The engine refused it — the slot filled up, or the package is not
          // offered then. That is the seed meeting the same rules as a
          // customer, but it is counted and reported: silently swallowing it
          // is how a seed quietly produces half the data it claims to.
          refused.push(`${localDate} ${pkg.key} ${slot.localStart}: ${err.message}`);
        }
      }
    }
  }

  // --- money ----------------------------------------------------------------
  // A package with a deposit gets the deposit only, and is then confirmed by
  // staff the way a phone booking is. Everything else is paid in full.
  let depositOnly = 0;
  let paidInFull = 0;
  let leftUnpaid = 0;
  // Only a confirmed booking can be completed or marked a no-show, so the
  // exceptions below are drawn from these rather than from everything made.
  const confirmed = [];

  for (const { booking, pkg, day } of made) {
    const snapshot = booking.pricing_snapshot;
    if (takesDeposit(pkg)) {
      if (chance(0.15)) { leftUnpaid += 1; continue; } // an enquiry that has not paid yet
      await recordManualPayment(pool, ctx, {
        bookingId: booking.id,
        amountCents: snapshot.charge_now_cents,
        method: pick(['eftpos', 'bank_transfer']),
        actorId: actor.uid,
        reason: 'deposit',
      });
      await confirmBookingByStaff(pool, booking.id, actor);
      depositOnly += 1;
      confirmed.push({ booking, pkg, day });
    } else {
      if (chance(0.08)) { leftUnpaid += 1; continue; } // a hold someone walked away from
      await recordManualPayment(pool, ctx, {
        bookingId: booking.id,
        amountCents: booking.total_cents,
        method: pick(['card', 'eftpos', 'cash']),
        actorId: actor.uid,
        reason: null,
      });
      paidInFull += 1;
      confirmed.push({ booking, pkg, day });
    }

    // Days already past: mark them off the way the desk would have.
    if (day === 0 && chance(0.5)) await markArrived(pool, booking.id, actor).catch(() => {});
  }

  // --- the exceptions a real fortnight has ----------------------------------
  // Two cancellations and two no-shows, taken from bookings far enough ahead
  // that cancelling them is unremarkable.
  // Counted, not assumed: a terminal transition can legitimately refuse (a
  // no-show needs a confirmed booking), and the summary should say what the
  // database actually holds.
  const tally = { cancelled: 0, noShow: 0, completed: 0 };
  const ran = async (key, fn) => { try { await fn(); tally[key] += 1; } catch { /* refused; reported below */ } };

  const cancellable = confirmed.filter((m) => m.day >= 3 && !isExclusive(m.pkg));
  for (const { booking } of cancellable.slice(0, 2)) {
    await ran('cancelled', async () => {
      const { refundAmountCents } = await cancelBooking(pool, ctx, booking.id, actor, { reason: 'Customer cancelled by phone' });
      // The refund is a separate step for the caller (booking never calls into
      // payments), and without it a cancelled booking still reads as "paid".
      if (refundAmountCents > 0) {
        await createRefund(pool, ctx, paymentsAdapter, {
          bookingId: booking.id, amountCents: refundAmountCents,
          reason: 'Customer cancelled by phone', actorId: actor.uid, actorRole: actor.role,
        });
      }
    });
  }
  for (const { booking } of cancellable.slice(2, 4)) {
    await ran('noShow', () => markNoShow(pool, booking.id, actor));
  }
  // And a couple of completed ones so the reports are not all future tense.
  for (const { booking } of confirmed.filter((m) => m.day === 0).slice(0, 2)) {
    await ran('completed', () => completeBooking(pool, booking.id, actor));
  }

  // --- one maintenance closure, placed where it clashes with nothing --------
  // A block does NOT check existing bookings, so a badly placed one would draw
  // hatching straight across real bookings and make the calendar look broken.
  // Find a day whose bookings all start late, and close the morning before them.
  // The window must also be inside the hours the venue actually opens, or the
  // block is both invisible on the calendar and meaningless.
  const openMinutes = config.packages.flatMap((p) => [p.availability, ...(p.availability.overrides ?? [])])
    .flatMap((r) => (r.windows ?? []).map((w) => Number(w.from.slice(0, 2)) * 60 + Number(w.from.slice(3, 5))));
  const opensAt = openMinutes.length ? Math.min(...openMinutes) : 9 * 60;

  let blockPlaced = null;
  for (let day = 2; day < DAYS && !blockPlaced; day += 1) {
    const localDate = localDateIn(day);
    const onThatDay = byDate.get(localDate) ?? [];
    // Only a day that has bookings: a closure on an empty day proves nothing,
    // and "earliest = end of day" would place it after closing time.
    if (onThatDay.length === 0) continue;
    const earliest = Math.min(...onThatDay.map((b) => b.startMin));
    // At least 90 clear minutes between the venue opening and the first booking.
    if (earliest - opensAt < 90) continue;
    const fromMin = opensAt;
    const toMin = earliest - 30;
    if (toMin - fromMin < 60) continue;
    const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    await createBlock(pool, {
      resourceKey: null,
      fromUtc: time.localToUTC(localDate, hhmm(fromMin)),
      toUtc: time.localToUTC(localDate, hhmm(toMin)),
      reason: 'Greens maintenance',
      createdBy: actor.uid,
    });
    blockPlaced = `${localDate} ${hhmm(fromMin)}-${hhmm(toMin)}`;
  }

  console.log([
    `seeded ${made.length} bookings across ${DAYS} days for ${config.venue.name}`,
    `  paid in full: ${paidInFull}`,
    `  deposit only (balance owing): ${depositOnly}`,
    `  unpaid holds: ${leftUnpaid}`,
    `  ${tally.cancelled} cancelled, ${tally.noShow} no-shows, ${tally.completed} completed`,
    blockPlaced ? `  maintenance block: ${blockPlaced} (clashes with nothing)` : '  no clear window found for a maintenance block',
    refused.length ? `  ${refused.length} refused by the engine, e.g. ${refused[0]}` : '',
  ].filter(Boolean).join('\n'));
} finally {
  await pool.end();
}
