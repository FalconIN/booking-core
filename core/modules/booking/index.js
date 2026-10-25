// The booking engine (BUILD.md 8.2). `createBooking` is hard rule 4's single
// entry point: web, admin and import all call it, and nothing else inserts
// into `bookings` or `booking_consumption` (see
// tests/regression/all-inserts-go-through-createBooking.test.js).
//
// `requestHold` is the extra layer the *web* path sits behind: idempotency,
// hold resumption and the per-customer/IP/phone rate limit described under
// "Other engine rules". Admin and import call `createBooking` directly —
// none of that session machinery applies to a staff member on the phone or
// a CSV import.

import { createHash } from 'node:crypto';
import { newId, newBookingRef } from '../../lib/ids.js';
import { writeAudit } from '../../lib/audit.js';
import { getPackage, price, isSlotOfferable, listSlotsForWeekday } from '../catalogue/index.js';
import { badRequest, forbidden, conflict, rateLimited, notFound, AppError, ErrorCodes } from '../../lib/errors.js';
import { withTransaction, lockResourcesInOrder } from '../../lib/db.js';
import { resolveConsumption, bufferedRange, assertCapacityAvailable } from './capacity.js';
import { lazilyExpireHolds } from './holds.js';
import { transition } from './state-machine.js';
import { findOrCreateCustomerByAuthUid, createWalkInCustomer, getCustomerById, updateOwnProfile } from '../customers/index.js';
import { checkRateLimit, buildRateLimitTiers } from '../../api/middleware/rate-limit.js';

const SOURCES = ['web', 'admin', 'import'];
const REF_COLLISION_RETRIES = 5;

// `db` is a pool or a transaction client; createBooking passes its client so a
// customer created for a booking is rolled back with it.
async function resolveCustomer(db, input, actor) {
  if (input.source === 'web') {
    return findOrCreateCustomerByAuthUid(db, { authUid: actor.uid, email: actor.email ?? null });
  }
  if (input.customerId) {
    const customer = await getCustomerById(db, input.customerId);
    if (!customer) throw badRequest(`unknown customerId "${input.customerId}"`);
    return customer;
  }
  if (input.customer) {
    return createWalkInCustomer(db, input.customer);
  }
  throw badRequest(`${input.source} bookings require either customerId or customer details`);
}

// input: { packageKey, localDate, localStart, guests: { adults, children },
//          addons?, notes?, dietaryNotes?, source, customerId?, customer?,
//          noExpiry? }
// actor: { uid, role, email? } — verified claims only, never trusted body fields.
export async function createBooking(pool, ctx, input, actor) {
  const { config, time, configHash } = ctx;

  if (!SOURCES.includes(input.source)) {
    throw badRequest(`source must be one of ${SOURCES.join(', ')}`);
  }
  if (input.source === 'web' && actor.role !== 'customer') {
    throw forbidden('web bookings must be created by the customer themselves');
  }
  if (input.source === 'admin' && !['staff', 'admin'].includes(actor.role)) {
    throw forbidden('admin bookings require staff or admin role');
  }
  if (input.source === 'import' && actor.role !== 'admin') {
    throw forbidden('import bookings require admin role');
  }

  const pkg = getPackage(config, input.packageKey);
  if (!pkg) throw badRequest(`unknown package key "${input.packageKey}"`);

  // Re-price server-side from config — the client never supplies a price
  // that matters (hard rule 12). This also validates guest counts (bug 16)
  // regardless of what widget the client used to collect them.
  const priced = price(config, { packageKey: input.packageKey, guests: input.guests, tickets: input.tickets, bundles: input.bundles, addons: input.addons });

  // Import (BUILD.md 8.8) brings historical bookings from a previous system:
  // they may be in the past or off this venue's current slot grid, so only
  // capacity (below) and guest validity (price() above) apply to them.
  const offerable = input.source === 'import' || isSlotOfferable({ config, packageKey: input.packageKey, localDate: input.localDate, localStart: input.localStart, time });
  if (!offerable) {
    throw conflict('SLOT_UNAVAILABLE', `"${input.packageKey}" is not offered at ${input.localDate} ${input.localStart}`);
  }

  const startsAtUtc = time.localToUTC(input.localDate, input.localStart);
  const endsAtUtc = time.addMinutes(startsAtUtc, pkg.duration_min);
  const requirements = resolveConsumption(config, pkg, priced.guests.total);
  const range = bufferedRange(startsAtUtc, endsAtUtc, pkg.buffer_before_min, pkg.buffer_after_min, time);

  const resourceKeysToLock = requirements.map((r) => r.resourceKey);

  return withTransaction(pool, async (client) => {
    await lockResourcesInOrder(client, resourceKeysToLock);
    await lazilyExpireHolds(client, time);
    await assertCapacityAvailable(client, { requirements, range });

    // Resolved INSIDE the transaction, and only once the slot is known to be
    // available: an admin or walk-in booking creates a customer row, and doing
    // that outside meant every failed attempt (a taken slot, most often) left
    // an orphan customer holding that person's name, email and phone for a
    // booking that never existed.
    const customer = await resolveCustomer(client, input, actor);

    const bookingId = newId();
    const holdExpiresAt = input.noExpiry ? null : time.addMinutes(time.now(), config.payments.hold_minutes);
    const createdBy = input.source === 'web' ? null : actor.uid;

    let attempts = 0;
    for (;;) {
      const ref = newBookingRef();
      try {
        await client.query(
          `INSERT INTO bookings (
             id, ref, customer_id, package_key, state, payment_status,
             starts_at, ends_at, local_date, local_start, duration_min,
             guests_total, guests_children, notes, dietary_notes, source,
             hold_expires_at, total_cents, paid_cents, refunded_cents, currency,
             pricing_snapshot, config_hash, created_by, external_ref
           ) VALUES (
             $1, $2, $3, $4, 'held', 'unpaid',
             $5, $6, $7, $8, $9,
             $10, $11, $12, $13, $14,
             $15, $16, 0, 0, $17,
             $18, $19, $20, $21
           )`,
          [
            bookingId, ref, customer.id, pkg.key,
            startsAtUtc.toISO(), endsAtUtc.toISO(), input.localDate, input.localStart, pkg.duration_min,
            priced.guests.total, priced.guests.children, input.notes ?? null, input.dietaryNotes ?? null, input.source,
            holdExpiresAt ? holdExpiresAt.toISO() : null, priced.total_cents, config.venue.currency,
            JSON.stringify(priced), configHash, createdBy, input.externalRef ?? null,
          ]
        );
        break;
      } catch (err) {
        if (err.code === '23505' && err.constraint === 'bookings_ref_key' && attempts < REF_COLLISION_RETRIES) {
          attempts += 1;
          continue;
        }
        throw err;
      }
    }

    for (const req of requirements) {
      await client.query(
        `INSERT INTO booking_consumption (id, booking_id, resource_key, units, during, active, exclusive)
           VALUES ($1, $2, $3, $4, tstzrange($5::timestamptz, $6::timestamptz, '[)'), true, $7)`,
        [newId(), bookingId, req.resourceKey, req.units, range.from.toISO(), range.to.toISO(), req.exclusive]
      );
    }

    for (const line of priced.lines) {
      if (line.kind !== 'addon') continue; // package line has no booking_items row (one row per addon variant only)
      await client.query(
        `INSERT INTO booking_items (id, booking_id, addon_key, variant_key, quantity, unit_price_cents, charge_at, line_total_cents)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [newId(), bookingId, line.key, line.variantKey, line.quantity, line.unit_price_cents, line.charge_at, line.line_total_cents]
      );
    }

    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1', [bookingId]);
    return {
      booking: rows[0],
      expires_at: holdExpiresAt ? holdExpiresAt.toUTC().toISO() : null,
      server_now: time.now().toUTC().toISO(),
    };
  });
}

// Only the fields that define "the same booking attempt" for idempotency
// and resume purposes — not the whole input object, so unrelated optional
// fields can't make an otherwise-identical retry look different.
function hashRequestBody(input) {
  const canonical = JSON.stringify({
    packageKey: input.packageKey,
    localDate: input.localDate,
    localStart: input.localStart,
    guests: input.guests,
    addons: input.addons ?? [],
    notes: input.notes ?? null,
    dietaryNotes: input.dietaryNotes ?? null,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

// The web-only wrapper around createBooking (BUILD.md 8.2 "Other engine
// rules"). `context` carries request-specific identifiers the rate limit
// buckets key on: { ip?, phone?, rateLimitTiers? (override for tests) }.
export async function requestHold(pool, ctx, input, actor, context = {}) {
  if (actor.role !== 'customer') throw forbidden('requestHold is for the customer web flow only');
  if (!input.idempotencyKey) throw badRequest('idempotencyKey is required');

  const requestHash = hashRequestBody(input);
  // Scoped per customer: one customer's key can never replay another's cached response.
  const idemScope = `bookings:${actor.uid}`;
  const existingIdem = await pool.query(
    'SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key = $2',
    [idemScope, input.idempotencyKey]
  );
  if (existingIdem.rows.length > 0) {
    if (existingIdem.rows[0].request_hash !== requestHash) {
      throw new AppError(ErrorCodes.IDEMPOTENCY_MISMATCH, 'Idempotency-Key was reused with a different request body', { status: 422 });
    }
    return existingIdem.rows[0].response;
  }

  let customer = await findOrCreateCustomerByAuthUid(pool, { authUid: actor.uid, email: actor.email ?? null });
  if (input.customer) customer = await updateOwnProfile(pool, customer.id, input.customer);

  const resumable = await pool.query(
    `SELECT * FROM bookings
       WHERE customer_id = $1 AND package_key = $2 AND local_date = $3 AND local_start = $4
         AND state = 'held' AND hold_expires_at > now()
       LIMIT 1`,
    [customer.id, input.packageKey, input.localDate, input.localStart]
  );

  let result;
  if (resumable.rows.length > 0) {
    const booking = resumable.rows[0];
    result = { booking, expires_at: booking.hold_expires_at.toISOString(), server_now: ctx.time.now().toUTC().toISO(), resumed: true };
  } else {
    const holdTier = context.rateLimitTiers ?? buildRateLimitTiers().hold;
    const checks = [checkRateLimit(pool, { bucket: `hold:customer:${customer.id}`, ...holdTier })];
    if (context.ip) checks.push(checkRateLimit(pool, { bucket: `hold:ip:${context.ip}`, ...holdTier }));
    if (context.phone) checks.push(checkRateLimit(pool, { bucket: `hold:phone:${context.phone}`, ...holdTier }));
    const allowed = (await Promise.all(checks)).every(Boolean);
    if (!allowed) throw rateLimited('Too many booking attempts — please wait a moment and try again');

    const activeHolds = await pool.query(
      `SELECT count(*)::int AS n FROM bookings WHERE customer_id = $1 AND state = 'held' AND hold_expires_at > now()`,
      [customer.id]
    );
    if (activeHolds.rows[0].n >= ctx.config.policies.max_concurrent_holds_per_customer) {
      throw conflict('CONFLICT', 'too many active holds for this customer');
    }

    result = await createBooking(pool, ctx, { ...input, source: 'web' }, actor);
  }

  await pool.query(
    `INSERT INTO idempotency_keys (scope, key, request_hash, response) VALUES ($1, $2, $3, $4)
     ON CONFLICT (scope, key) DO NOTHING`,
    [idemScope, input.idempotencyKey, requestHash, JSON.stringify(result)]
  );
  return result;
}

// --- Payment-triggered transitions (BUILD.md 8.3) --------------------------
// The payments module owns the `payments`/`refunds`/`stripe_events` tables,
// but `bookings` belongs to this module — so payments calls through these
// functions rather than writing bookings itself ("modules own their
// tables"). Every one of these takes a `client` (not a pool) so the caller
// can run it inside the SAME transaction as its own webhook/payment-row
// writes: the booking confirmation and the payment that caused it must
// commit together or not at all.

// The one place that decides what `payment_status` a given amount means, so
// the Stripe path, the manual path and the late-payment path can never drift
// apart again. 'partially_paid' is the deposit case: real money has arrived
// and more is owed (migration 0006). It is deliberately NOT 'processing',
// which means an intent is in flight.
export function paymentStatusFor(paidCents, totalCents) {
  if (paidCents >= totalCents) return 'paid';
  if (paidCents > 0) return 'partially_paid';
  return 'unpaid';
}

// Idempotent: a replayed payment_intent.succeeded for an already-confirmed
// booking (same paid amount) is a safe no-op, not an error — webhook
// handlers must be safe to run twice (BUILD.md 8.3).
export async function confirmBookingForPayment(client, bookingId, { paidCents }) {
  const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
  const booking = rows[0];
  if (!booking) throw notFound('booking not found');

  if (booking.state === 'confirmed' && booking.paid_cents === paidCents) {
    return booking;
  }
  if (booking.state !== 'confirmed') {
    transition(booking.state, 'CONFIRM'); // throws ILLEGAL_TRANSITION if this booking can't be confirmed from here
  }

  // A deposit confirms the booking but does NOT settle it: saying 'paid' here
  // told the admin the booking was square while the balance was outstanding,
  // and locked the customer out of paying it (createOrReuseIntent refuses a
  // paid booking). The state is still 'confirmed' — a deposit booking is a
  // real booking — only the money status differs.
  const { rows: updated } = await client.query(
    `UPDATE bookings SET state = 'confirmed', payment_status = $1, paid_cents = $2,
        confirmed_at = COALESCE(confirmed_at, now()), updated_at = now(), version = version + 1
      WHERE id = $3 RETURNING *`,
    [paymentStatusFor(paidCents, booking.total_cents), paidCents, bookingId]
  );
  return updated[0];
}

// A PaymentIntent reaching a terminal, non-retryable failure (canceled)
// releases the hold immediately (BUILD.md 8.2: "Holds are released
// immediately on payment failure, cancellation and explicit abandon").
// A merely-declined attempt (payment_intent.payment_failed) does NOT come
// through here — see DECISIONS.md D4.1 for why that's handled by
// markBookingPaymentStatus instead, without releasing the hold.
export async function releaseBookingForCanceledPayment(client, bookingId, reason = 'payment canceled') {
  const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
  const booking = rows[0];
  if (!booking) throw notFound('booking not found');

  if (['cancelled', 'expired', 'completed', 'no_show'].includes(booking.state)) {
    return booking; // already terminal — idempotent no-op for a replayed event
  }
  const nextState = transition(booking.state, 'CANCEL');

  const { rows: updated } = await client.query(
    `UPDATE bookings SET state = $1, payment_status = 'failed', cancelled_at = now(), cancel_reason = $2,
        updated_at = now(), version = version + 1
      WHERE id = $3 RETURNING *`,
    [nextState, reason, bookingId]
  );
  await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = $1', [bookingId]);
  return updated[0];
}

// For payment_status-only transitions that don't change bookings.state at
// all (a declined attempt, or an intent moving to "processing" during an
// Afterpay redirect).
export async function markBookingPaymentStatus(clientOrPool, bookingId, paymentStatus) {
  const { rows } = await clientOrPool.query(
    `UPDATE bookings SET payment_status = $1, updated_at = now(), version = version + 1 WHERE id = $2 RETURNING *`,
    [paymentStatus, bookingId]
  );
  if (!rows[0]) throw notFound('booking not found');
  return rows[0];
}

// A manual (cash/EFTPOS/bank transfer) or Stripe payment landing against a
// booking. Increments paid_cents; if that now covers the total, confirms a
// still-held booking in the same update (so a manual "mark as paid" during
// a phone booking doesn't need a second round trip).
export async function applyManualPayment(client, bookingId, amountCents) {
  const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
  const booking = rows[0];
  if (!booking) throw notFound('booking not found');

  const newPaid = booking.paid_cents + amountCents;
  const fullyPaid = newPaid >= booking.total_cents;

  if (fullyPaid && booking.state === 'held') {
    const nextState = transition(booking.state, 'CONFIRM');
    const { rows: updated } = await client.query(
      `UPDATE bookings SET paid_cents = $1, payment_status = 'paid', state = $2,
          confirmed_at = COALESCE(confirmed_at, now()), updated_at = now(), version = version + 1
        WHERE id = $3 RETURNING *`,
      [newPaid, nextState, bookingId]
    );
    return updated[0];
  }

  // A part-payment is 'partially_paid', not 'processing': the money is here,
  // it is simply not all of it. 'processing' is reserved for an intent in
  // flight (an Afterpay redirect), which is a different thing entirely.
  const paymentStatus = newPaid > 0 ? paymentStatusFor(newPaid, booking.total_cents) : booking.payment_status;
  const { rows: updated } = await client.query(
    `UPDATE bookings SET paid_cents = $1, payment_status = $2, updated_at = now(), version = version + 1 WHERE id = $3 RETURNING *`,
    [newPaid, paymentStatus, bookingId]
  );
  return updated[0];
}

// Refund amount can never exceed what was paid minus what was already
// refunded (defense in depth — payments.createRefund already checks this
// before calling Stripe at all, this is the second, DB-transaction-backed
// check on the same invariant).
export async function applyRefund(client, bookingId, amountCents) {
  const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
  const booking = rows[0];
  if (!booking) throw notFound('booking not found');

  const available = booking.paid_cents - booking.refunded_cents;
  if (amountCents > available) {
    throw conflict('CONFLICT', `refund amount ${amountCents} exceeds available ${available} (paid ${booking.paid_cents}, already refunded ${booking.refunded_cents})`);
  }
  const newRefunded = booking.refunded_cents + amountCents;
  const paymentStatus = newRefunded === booking.paid_cents ? 'refunded' : 'partially_refunded';

  const { rows: updated } = await client.query(
    `UPDATE bookings SET refunded_cents = $1, payment_status = $2, updated_at = now(), version = version + 1 WHERE id = $3 RETURNING *`,
    [newRefunded, paymentStatus, bookingId]
  );
  return updated[0];
}

// Bug 19 — late payment: a payment succeeded after the hold had already
// expired (or expires in the same race). Re-check capacity for this
// booking's own slot, excluding its own consumption, against CURRENT
// config (deliberately not the booking's frozen pricing_snapshot — "is the
// slot still physically free" is a live fact about the venue, not a price).
// If still free, confirm it. If not, the caller (payments module) must
// refund in full and alert admin — this function only decides which one
// applies and leaves the booking in the right state for the booking side
// of the matter.
export async function confirmOrReleaseLatePayment(pool, ctx, bookingId, { paidCents }) {
  const { config, time } = ctx;
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const booking = rows[0];
    if (!booking) throw notFound('booking not found');

    // A booking the customer or admin deliberately cancelled is never
    // reclaimable, no matter how much capacity re-opened up — only a
    // booking that simply ran out the clock (held -> expired, or still
    // held) is eligible for revival here.
    const reclaimable = booking.state === 'held' || booking.state === 'expired';

    const pkg = reclaimable ? getPackage(config, booking.package_key) : null;
    const requirements = pkg ? resolveConsumption(config, pkg, booking.guests_total) : [];
    const range = pkg ? bufferedRange(booking.starts_at, booking.ends_at, pkg.buffer_before_min, pkg.buffer_after_min, time) : null;

    await lockResourcesInOrder(client, requirements.map((r) => r.resourceKey));
    await lazilyExpireHolds(client, time);

    let stillAvailable = false;
    if (pkg) {
      try {
        await assertCapacityAvailable(client, { requirements, range, excludeBookingId: bookingId });
        stillAvailable = true;
      } catch (err) {
        if (err.code !== 'SLOT_UNAVAILABLE') throw err;
      }
    }

    if (stillAvailable) {
      // The sweeper or the lazy-expiry above may already have deactivated
      // this booking's own consumption rows (and/or flipped its state to
      // 'expired') — reclaim the slot and confirm. This deliberately does
      // NOT go through confirmBookingForPayment/transition(): the general
      // state table keeps 'expired' fully terminal on purpose, since a
      // generic caller must never confirm an expired booking without
      // first re-checking capacity. This UPDATE is the one place that
      // exception is allowed, precisely because the capacity re-check
      // just above it, inside this same transaction, is what makes it safe.
      await client.query('UPDATE booking_consumption SET active = true WHERE booking_id = $1', [bookingId]);
      const { rows: confirmedRows } = await client.query(
        `UPDATE bookings SET state = 'confirmed', payment_status = $1, paid_cents = $2,
            confirmed_at = COALESCE(confirmed_at, now()), updated_at = now(), version = version + 1
          WHERE id = $3 RETURNING *`,
        [paymentStatusFor(paidCents, booking.total_cents), paidCents, bookingId]
      );
      return { outcome: 'confirmed', booking: confirmedRows[0] };
    }

    await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = $1', [bookingId]);
    // Record that the money WAS captured (paid_cents reflects what Stripe
    // actually took, independent of whether the booking got confirmed) so
    // the refund the caller is about to issue passes the
    // refund-never-exceeds-paid check instead of looking like a refund
    // against a booking that was never paid.
    await client.query(
      `UPDATE bookings SET state = CASE WHEN state = 'held' THEN 'expired' ELSE state END,
          paid_cents = $2, payment_status = $3, updated_at = now(), version = version + 1
        WHERE id = $1`,
      [bookingId, paidCents, paymentStatusFor(paidCents, booking.total_cents)]
    );
    const { rows: finalRows } = await client.query('SELECT * FROM bookings WHERE id = $1', [bookingId]);
    return { outcome: 'refund_required', booking: finalRows[0] };
  });
}

// --- Edit, move, cancel (BUILD.md 8.2, bugs 12 and 13) ----------------------
// Deliberately implemented here, in the booking module, rather than in a
// file that also imports payments — payments already imports booking
// (confirmBookingForPayment etc.), so booking importing payments back would
// be a cycle. Instead, every function below only ever changes `bookings`,
// `booking_consumption`, `booking_items` and `audit_log` (all booking-owned)
// and returns a `{ ..., deltaCents }` or `{ ..., refundAmountCents }` the
// CALLER acts on by calling into payments afterward (createAdjustmentIntent
// or createRefund) if it's non-zero. That orchestration belongs at the API
// route layer (Phase 7/8), which already has to coordinate both modules —
// it is not "venue logic in core", it's ordinary cross-module composition
// at the entry point, the same shape every HTTP handler already has.
//
// New consumption rows inserted here (for the booking's new slot) are not a
// second "booking creation" path — hard rule 4 is about preventing an
// uncoordinated path that bypasses the lock-and-check protocol (the bug 1/2
// class of problem); an edit goes through the identical
// lock -> lazily-expire -> check-capacity-excluding-self protocol as
// createBooking, just against an existing row instead of a new one.

// core/lib/db.js configures pg to return DATE columns as plain
// 'YYYY-MM-DD' strings (never a JS Date — see its own comment for why:
// Date.toISOString() silently shifts the calendar date on any server not
// running in UTC). The Date branch here is defense in depth only, using
// LOCAL getters (not toISOString/getUTC*) to match how such a Date would
// have been constructed, in case anything upstream of this call ever
// hands back a real Date for a DATE column.
function formatLocalDate(value) {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}
function formatLocalTime(value) {
  return String(value).slice(0, 5);
}

// Policy is validated at config load to be sorted descending by
// hours_before with a trailing { hours_before: 0 } catch-all (core/lib/config.js),
// so the first rule whose hours_before is <= hoursBeforeStart is always the
// most specific match.
export function refundPercentForHours(policy, hoursBeforeStart) {
  for (const rule of policy) {
    if (hoursBeforeStart >= rule.hours_before) return rule.percent;
  }
  return 0;
}

async function reconstructAddonSelections(clientOrPool, bookingId) {
  const { rows } = await clientOrPool.query('SELECT addon_key, variant_key, quantity FROM booking_items WHERE booking_id = $1', [bookingId]);
  const byAddon = new Map();
  for (const row of rows) {
    if (!byAddon.has(row.addon_key)) byAddon.set(row.addon_key, []);
    byAddon.get(row.addon_key).push({ variantKey: row.variant_key, quantity: row.quantity });
  }
  return [...byAddon.entries()].map(([addonKey, variants]) => ({ addonKey, variants }));
}

// Ticket-tier bookings have no booking_items rows for their tickets (those are
// addon-only), so an edit rebuilds the selection from the stored pricing
// snapshot — the same place the money came from. Returns null for every other
// pricing model, whose selection is just the guest counts.
function reconstructTicketSelection(before) {
  const lines = before.pricing_snapshot?.lines ?? [];
  const ticketLines = lines.filter((l) => l.kind === 'ticket');
  if (ticketLines.length === 0) return null;
  return {
    tickets: ticketLines.filter((l) => l.composition_index === undefined).map((l) => ({ tierKey: l.key, quantity: l.quantity })),
    bundles: ticketLines.filter((l) => l.composition_index !== undefined).map((l) => ({ bundleKey: l.key, compositionIndex: l.composition_index, quantity: l.quantity })),
  };
}

// What an edit should ask for (or give back) ONLINE, given what the booking
// has already taken.
//
// The old rule was `new total - paid`, which was right only while every
// confirmed booking had paid its total in full. Two things break that: a
// deposit, where the balance is due later and is not this edit's business,
// and collect-on-arrival add-ons, which are in `total_cents` but were never
// charged online. Measuring those against the total made an edit that did not
// change the price demand the entire outstanding balance.
//
// So: a booking that still owes money is squared against what the re-priced
// booking asks for online now; one that is already settled in full is squared
// against the new total, so a genuine price rise or drop still charges or
// refunds the difference.
function onlineDeltaCents(before, priced) {
  const settledInFull = before.paid_cents >= before.total_cents;
  const dueNowCents = settledInFull ? priced.total_cents : priced.charge_now_cents;
  return dueNowCents - before.paid_cents;
}

// Read-only preview — no locks, no writes. Capacity could theoretically
// change between this call and a real editBooking/moveBooking, which is an
// acceptable, inherent property of any "quote" (the real edit re-checks
// atomically under its own locks regardless of what the quote said).
// `actor` is required for ownership enforcement: a customer may only quote
// their own booking (ownership-idor-all-customer-routes). Admin/staff pass
// an actor too, just never fail the check (resolveCustomer's owns-check
// below only runs for role 'customer').
async function assertOwnsBookingOrAdmin(clientOrPool, booking, actor) {
  if (actor.role === 'customer') {
    const owner = await clientOrPool.query('SELECT 1 FROM customers WHERE id = $1 AND auth_uid = $2', [booking.customer_id, actor.uid]);
    if (owner.rows.length === 0) throw forbidden('not your booking');
  }
}

export async function quoteEdit(pool, ctx, bookingId, changes, actor) {
  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [bookingId]);
  const before = rows[0];
  if (!before) throw notFound('booking not found');
  await assertOwnsBookingOrAdmin(pool, before, actor);

  const packageKey = changes.packageKey ?? before.package_key;
  const pkg = getPackage(ctx.config, packageKey);
  if (!pkg) throw badRequest(`unknown package key "${packageKey}"`);
  const guests = changes.guests ?? { adults: before.guests_total - before.guests_children, children: before.guests_children };
  const addons = changes.addons ?? (await reconstructAddonSelections(pool, bookingId));
  const prior = reconstructTicketSelection(before);

  const priced = price(ctx.config, {
    packageKey,
    guests,
    tickets: changes.tickets ?? prior?.tickets,
    bundles: changes.bundles ?? prior?.bundles,
    addons,
  });
  const deltaCents = onlineDeltaCents(before, priced);
  return { newTotalCents: priced.total_cents, deltaCents, requiresPayment: deltaCents > 0, refundCents: deltaCents < 0 ? -deltaCents : 0 };
}

// Shared by editBooking (customer) and moveBooking (admin) — identical
// re-price / re-check-capacity-excluding-self / replace-consumption /
// replace-items / audit-log mechanics, differing only in cutoff
// enforcement and whether the price difference is waived.
async function performEdit(pool, ctx, bookingId, changes, actor, { requireCutoff, waiveDelta = false, auditAction, cancelReason = null }) {
  const { config, time } = ctx;

  const result = await withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const before = rows[0];
    if (!before) throw notFound('booking not found');
    await assertOwnsBookingOrAdmin(client, before, actor);
    if (!['held', 'confirmed'].includes(before.state)) {
      throw new AppError(ErrorCodes.ILLEGAL_TRANSITION, `cannot edit a booking in state "${before.state}"`, { status: 409 });
    }

    if (requireCutoff) {
      const hoursBeforeStart = time.diffMinutes(before.starts_at, time.now()) / 60;
      if (hoursBeforeStart < config.policies.customer_edit_cutoff_hours) {
        throw conflict('CONFLICT', `editing is no longer allowed within ${config.policies.customer_edit_cutoff_hours}h of the booking start`);
      }
    }

    const packageKey = changes.packageKey ?? before.package_key;
    const pkg = getPackage(config, packageKey);
    if (!pkg) throw badRequest(`unknown package key "${packageKey}"`);
    const guests = changes.guests ?? { adults: before.guests_total - before.guests_children, children: before.guests_children };
    const localDate = changes.localDate ?? formatLocalDate(before.local_date);
    const localStart = changes.localStart ?? formatLocalTime(before.local_start);
    const addons = changes.addons ?? (await reconstructAddonSelections(client, bookingId));
    const prior = reconstructTicketSelection(before);

    const priced = price(config, {
      packageKey,
      guests,
      tickets: changes.tickets ?? prior?.tickets,
      bundles: changes.bundles ?? prior?.bundles,
      addons,
    });
    const offerable = isSlotOfferable({ config, packageKey, localDate, localStart, time });
    if (!offerable) throw conflict('SLOT_UNAVAILABLE', `"${packageKey}" is not offered at ${localDate} ${localStart}`);

    const startsAtUtc = time.localToUTC(localDate, localStart);
    const endsAtUtc = time.addMinutes(startsAtUtc, pkg.duration_min);
    const requirements = resolveConsumption(config, pkg, priced.guests.total);
    const range = bufferedRange(startsAtUtc, endsAtUtc, pkg.buffer_before_min, pkg.buffer_after_min, time);

    await lockResourcesInOrder(client, requirements.map((r) => r.resourceKey));
    await lazilyExpireHolds(client, time);
    // excludeBookingId: bug 13's "edit-excludes-own-consumption" — this
    // booking's own (pre-edit) consumption rows must never count against
    // itself when re-checking the new slot/guest count.
    await assertCapacityAvailable(client, { requirements, range, excludeBookingId: bookingId });

    await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = $1', [bookingId]);
    for (const req of requirements) {
      await client.query(
        `INSERT INTO booking_consumption (id, booking_id, resource_key, units, during, active, exclusive)
           VALUES ($1, $2, $3, $4, tstzrange($5::timestamptz, $6::timestamptz, '[)'), true, $7)`,
        [newId(), bookingId, req.resourceKey, req.units, range.from.toISO(), range.to.toISO(), req.exclusive]
      );
    }

    await client.query('DELETE FROM booking_items WHERE booking_id = $1', [bookingId]);
    for (const line of priced.lines) {
      if (line.kind !== 'addon') continue;
      await client.query(
        `INSERT INTO booking_items (id, booking_id, addon_key, variant_key, quantity, unit_price_cents, charge_at, line_total_cents)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [newId(), bookingId, line.key, line.variantKey, line.quantity, line.unit_price_cents, line.charge_at, line.line_total_cents]
      );
    }

    // "Compute the delta against what was paid" (BUILD.md 8.2) — not
    // against the old total_cents. total_cents itself always reflects the
    // real new price (accurate reporting/revenue), even when waiveDelta
    // means the caller won't actually charge or refund that difference.
    const rawDeltaCents = onlineDeltaCents(before, priced);
    const deltaCents = waiveDelta ? 0 : rawDeltaCents;

    const { rows: updatedRows } = await client.query(
      `UPDATE bookings SET package_key = $1, starts_at = $2, ends_at = $3, local_date = $4, local_start = $5, duration_min = $6,
          guests_total = $7, guests_children = $8, total_cents = $9, pricing_snapshot = $10, config_hash = $11,
          updated_at = now(), version = version + 1
        WHERE id = $12 RETURNING *`,
      [packageKey, startsAtUtc.toISO(), endsAtUtc.toISO(), localDate, localStart, pkg.duration_min,
       priced.guests.total, priced.guests.children, priced.total_cents, JSON.stringify(priced), ctx.configHash, bookingId]
    );
    const after = updatedRows[0];

    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action: auditAction, entity: 'bookings', entityId: bookingId, before, after });

    return { booking: after, deltaCents, rawDeltaCents, ref: after.ref };
  });

  ctx.bus?.emit(requireCutoff ? 'booking.edited' : 'booking.moved', { bookingId });
  return result;
}

// Customer self-service edit: date, slot, guests, add-ons, within
// customer_edit_cutoff_hours. The caller creates an adjustment payment if
// `deltaCents > 0`, or a refund if `deltaCents < 0` (payments.createRefund
// — refund-never-exceeds-paid applies exactly as it does everywhere else).
export async function editBooking(pool, ctx, bookingId, changes, actor) {
  if (actor.role !== 'customer') throw forbidden('editBooking is for the customer self-service path only — admin uses moveBooking');
  return performEdit(pool, ctx, bookingId, changes, actor, { requireCutoff: true, auditAction: 'booking_edited' });
}

// Admin move/rebook: no cutoff, a required reason, and the option to waive
// the price difference. The ref and any existing payment are untouched —
// this UPDATEs the existing row, it never creates a new one (bug 12).
export async function moveBooking(pool, ctx, bookingId, changes, actor, { reason, waiveDelta = false } = {}) {
  if (!['staff', 'admin'].includes(actor.role)) throw forbidden('moveBooking requires staff or admin role');
  if (!reason) throw badRequest('moveBooking requires a reason');
  return performEdit(pool, ctx, bookingId, changes, actor, { requireCutoff: false, waiveDelta, auditAction: 'booking_moved' });
}

// Read-only preview of what a cancellation would refund right now.
export async function quoteCancel(pool, ctx, bookingId, actor) {
  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [bookingId]);
  const booking = rows[0];
  if (!booking) throw notFound('booking not found');
  await assertOwnsBookingOrAdmin(pool, booking, actor);
  const hoursBeforeStart = ctx.time.diffMinutes(booking.starts_at, ctx.time.now()) / 60;
  const percent = refundPercentForHours(ctx.config.policies.refund, hoursBeforeStart);
  const refundCents = refundableFor(booking, percent);
  return { hoursBeforeStart, percent, refundCents, nonRefundableDepositCents: withheldDeposit(booking) };
}

// A non-refundable deposit is money the venue keeps whatever the policy says,
// because the slot could not be resold at short notice. It is withheld from the
// refund rather than changing the policy percentage, so a 100% refund of a
// deposit booking still returns everything ABOVE the deposit.
function withheldDeposit(booking) {
  const snap = booking.pricing_snapshot ?? {};
  if (!snap.deposit_non_refundable || !snap.deposit_cents) return 0;
  return Math.min(snap.deposit_cents, booking.paid_cents);
}

function refundableFor(booking, percent) {
  const withheld = withheldDeposit(booking);
  const refundable = Math.max(0, booking.paid_cents - withheld);
  return Math.round((refundable * percent) / 100);
}

// Customer cancel applies the refund policy exactly; admin cancel may
// override the amount (any amount, with a reason — BUILD.md 8.2). The
// caller issues the actual payments.createRefund afterward if
// refundAmountCents > 0, same pattern as editBooking/moveBooking's delta.
export async function cancelBooking(pool, ctx, bookingId, actor, { reason = null, overrideAmountCents = null } = {}) {
  if (['staff', 'admin'].includes(actor.role) && !reason) {
    throw badRequest('admin cancellation requires a reason');
  }

  const result = await withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const before = rows[0];
    if (!before) throw notFound('booking not found');

    const hoursBeforeStart = ctx.time.diffMinutes(before.starts_at, ctx.time.now()) / 60;
    const percent = refundPercentForHours(ctx.config.policies.refund, hoursBeforeStart);
    // Withholds a non-refundable deposit; identical to the full paid amount
    // for every booking that does not have one.
    const policyAmountCents = refundableFor(before, percent);

    await assertOwnsBookingOrAdmin(client, before, actor);

    let refundAmountCents;
    if (actor.role === 'customer') {
      refundAmountCents = policyAmountCents;
    } else {
      refundAmountCents = overrideAmountCents ?? policyAmountCents;
      const available = before.paid_cents - before.refunded_cents;
      if (refundAmountCents > available) {
        throw conflict('CONFLICT', `override refund ${refundAmountCents} exceeds available ${available}`);
      }
    }

    const nextState = transition(before.state, 'CANCEL');
    const { rows: updated } = await client.query(
      `UPDATE bookings SET state = $1, cancelled_at = now(), cancel_reason = $2, updated_at = now(), version = version + 1 WHERE id = $3 RETURNING *`,
      [nextState, reason ?? 'customer cancelled', bookingId]
    );
    await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = $1', [bookingId]);
    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action: 'booking_cancelled', entity: 'bookings', entityId: bookingId, before, after: updated[0] });
    return { booking: updated[0], refundAmountCents };
  });

  ctx.bus?.emit('booking.canceled', { bookingId });
  return result;
}

// Complete / no-show (BUILD.md 8.2): admin actions, audit-logged. Both are
// simple state transitions with no capacity/payment side effects — the
// resource's consumption window has already passed by the time either is
// recorded, so there's nothing left to release.
async function applyTerminalEvent(pool, bookingId, actor, event, action) {
  if (!['staff', 'admin'].includes(actor.role)) throw forbidden(`${action} requires staff or admin role`);
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const before = rows[0];
    if (!before) throw notFound('booking not found');
    const nextState = transition(before.state, event);
    const { rows: updated } = await client.query(
      `UPDATE bookings SET state = $1, updated_at = now(), version = version + 1 WHERE id = $2 RETURNING *`,
      [nextState, bookingId]
    );
    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action, entity: 'bookings', entityId: bookingId, before, after: updated[0] });
    return { booking: updated[0] };
  });
}

export const completeBooking = (pool, bookingId, actor) => applyTerminalEvent(pool, bookingId, actor, 'COMPLETE', 'booking_completed');
export const markNoShow = (pool, bookingId, actor) => applyTerminalEvent(pool, bookingId, actor, 'NO_SHOW', 'booking_no_show');

export { transition, BOOKING_STATES, BOOKING_EVENTS } from './state-machine.js';
export { lazilyExpireHolds, sweepExpiredHolds, abandonHold } from './holds.js';
export { resolveConsumption, assertCapacityAvailable } from './capacity.js';

// Read-only availability for the customer calendar/slot picker. Applies the
// same predicates createBooking applies (offerable + capacity), so the picker
// can never show a slot the write path would reject for a static reason; the
// write path still re-checks under lock, because availability can change
// between this read and the booking.
export async function listAvailability(pool, ctx, { packageKey, localDate, guestsTotal = 1 }) {
  const { config, time } = ctx;
  const pkg = getPackage(config, packageKey);
  if (!pkg) throw badRequest(`unknown package key "${packageKey}"`);
  const slots = listSlotsForWeekday(config, packageKey, time.localWeekday(localDate), localDate);
  const out = [];
  for (const localStart of slots) {
    if (!isSlotOfferable({ config, packageKey, localDate, localStart, time })) continue;
    const startsAt = time.localToUTC(localDate, localStart);
    const range = bufferedRange(startsAt, time.addMinutes(startsAt, pkg.duration_min), pkg.buffer_before_min, pkg.buffer_after_min, time);
    const requirements = resolveConsumption(config, pkg, guestsTotal);
    const client = await pool.connect();
    try {
      // `remaining` is how many more guests would still fit after this party,
      // so a picker can mark a slot that is nearly full. null for a package
      // that takes the venue exclusively, where the question does not apply.
      const { remaining } = await assertCapacityAvailable(client, { requirements, range });
      out.push({ localStart, remaining });
    } catch (err) {
      if (err.code !== 'SLOT_UNAVAILABLE') throw err;
    } finally {
      client.release();
    }
  }
  return out;
}

// Import only: moves a freshly created import booking out of 'held' to its
// historical state without touching payments or sending anything.
export async function finalizeImportedBooking(pool, bookingId, { completed = false } = {}) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    if (!rows[0]) throw notFound('booking not found');
    let state = rows[0].state;
    if (state === 'held') state = transition(state, 'CONFIRM');
    if (completed && state === 'confirmed') state = transition(state, 'COMPLETE');
    const { rows: updated } = await client.query(
      `UPDATE bookings SET state = $1, hold_expires_at = NULL, confirmed_at = COALESCE(confirmed_at, now()), updated_at = now(), version = version + 1 WHERE id = $2 RETURNING *`,
      [state, bookingId]
    );
    return updated[0];
  });
}

// Reconciliation only (payments/reconcile.js, run with --apply): sets paid_cents
// to what the provider says was captured, audit-logged with before/after.
export async function correctPaidCents(pool, bookingId, paidCents, actor) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const before = rows[0];
    if (!before) throw notFound('booking not found');
    const { rows: updated } = await client.query(
      'UPDATE bookings SET paid_cents = $1, updated_at = now(), version = version + 1 WHERE id = $2 RETURNING *',
      [paidCents, bookingId]
    );
    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action: 'paid_cents_reconciled', entity: 'bookings', entityId: bookingId, before: { paid_cents: before.paid_cents }, after: { paid_cents: paidCents } });
    return updated[0];
  });
}

// Front desk: confirm a held booking without online payment (a phone booking the
// customer will pay for on arrival, or one the venue is happy to hold). The hold
// timer is cleared so it can never expire out from under the customer. Audit-logged.
export async function confirmBookingByStaff(pool, bookingId, actor) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const before = rows[0];
    if (!before) throw notFound('booking not found');
    const nextState = transition(before.state, 'CONFIRM');
    const { rows: updated } = await client.query(
      `UPDATE bookings SET state = $1, hold_expires_at = NULL, confirmed_at = COALESCE(confirmed_at, now()), updated_at = now(), version = version + 1 WHERE id = $2 RETURNING *`,
      [nextState, bookingId]
    );
    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action: 'booking_confirmed_by_staff', entity: 'bookings', entityId: bookingId, before, after: updated[0] });
    return updated[0];
  });
}

// Front desk: the party has arrived. Idempotent (a second tap keeps the first arrival time).
export async function markArrived(pool, bookingId, actor) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const before = rows[0];
    if (!before) throw notFound('booking not found');
    if (before.state !== 'confirmed') {
      throw new AppError(ErrorCodes.ILLEGAL_TRANSITION, `only a confirmed booking can be marked arrived (this one is "${before.state}")`, { status: 409 });
    }
    if (before.arrived_at) return before;
    const { rows: updated } = await client.query('UPDATE bookings SET arrived_at = now(), updated_at = now(), version = version + 1 WHERE id = $1 RETURNING *', [bookingId]);
    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action: 'booking_marked_arrived', entity: 'bookings', entityId: bookingId, before: { arrived_at: null }, after: { arrived_at: updated[0].arrived_at } });
    return updated[0];
  });
}
