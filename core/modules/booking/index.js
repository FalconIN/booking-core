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
import { getPackage, price, isSlotOfferable } from '../catalogue/index.js';
import { badRequest, forbidden, conflict, rateLimited, notFound, AppError, ErrorCodes } from '../../lib/errors.js';
import { withTransaction, lockResourcesInOrder } from '../../lib/db.js';
import { resolveConsumption, bufferedRange, assertCapacityAvailable } from './capacity.js';
import { lazilyExpireHolds } from './holds.js';
import { transition } from './state-machine.js';
import { findOrCreateCustomerByAuthUid, createWalkInCustomer, getCustomerById } from '../customers/index.js';
import { checkRateLimit, buildRateLimitTiers } from '../../api/middleware/rate-limit.js';

const SOURCES = ['web', 'admin', 'import'];
const REF_COLLISION_RETRIES = 5;

async function resolveCustomer(pool, input, actor) {
  if (input.source === 'web') {
    return findOrCreateCustomerByAuthUid(pool, { authUid: actor.uid, email: actor.email ?? null });
  }
  if (input.customerId) {
    const customer = await getCustomerById(pool, input.customerId);
    if (!customer) throw badRequest(`unknown customerId "${input.customerId}"`);
    return customer;
  }
  if (input.customer) {
    return createWalkInCustomer(pool, input.customer);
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
  const priced = price(config, { packageKey: input.packageKey, guests: input.guests, addons: input.addons });

  const offerable = isSlotOfferable({ config, packageKey: input.packageKey, localDate: input.localDate, localStart: input.localStart, time });
  if (!offerable) {
    throw conflict('SLOT_UNAVAILABLE', `"${input.packageKey}" is not offered at ${input.localDate} ${input.localStart}`);
  }

  const startsAtUtc = time.localToUTC(input.localDate, input.localStart);
  const endsAtUtc = time.addMinutes(startsAtUtc, pkg.duration_min);
  const requirements = resolveConsumption(config, pkg, priced.guests.total);
  const range = bufferedRange(startsAtUtc, endsAtUtc, pkg.buffer_before_min, pkg.buffer_after_min, time);

  const customer = await resolveCustomer(pool, input, actor);
  const resourceKeysToLock = requirements.map((r) => r.resourceKey);

  return withTransaction(pool, async (client) => {
    await lockResourcesInOrder(client, resourceKeysToLock);
    await lazilyExpireHolds(client, time);
    await assertCapacityAvailable(client, { requirements, range });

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
             pricing_snapshot, config_hash, created_by
           ) VALUES (
             $1, $2, $3, $4, 'held', 'unpaid',
             $5, $6, $7, $8, $9,
             $10, $11, $12, $13, $14,
             $15, $16, 0, 0, $17,
             $18, $19, $20
           )`,
          [
            bookingId, ref, customer.id, pkg.key,
            startsAtUtc.toISO(), endsAtUtc.toISO(), input.localDate, input.localStart, pkg.duration_min,
            priced.guests.total, priced.guests.children, input.notes ?? null, input.dietaryNotes ?? null, input.source,
            holdExpiresAt ? holdExpiresAt.toISO() : null, priced.total_cents, config.venue.currency,
            JSON.stringify(priced), configHash, createdBy,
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
      expires_at: holdExpiresAt ? holdExpiresAt.toISO() : null,
      server_now: time.now().toISO(),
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
  const existingIdem = await pool.query(
    'SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key = $2',
    ['bookings', input.idempotencyKey]
  );
  if (existingIdem.rows.length > 0) {
    if (existingIdem.rows[0].request_hash !== requestHash) {
      throw new AppError(ErrorCodes.IDEMPOTENCY_MISMATCH, 'Idempotency-Key was reused with a different request body', { status: 422 });
    }
    return existingIdem.rows[0].response;
  }

  const customer = await findOrCreateCustomerByAuthUid(pool, { authUid: actor.uid, email: actor.email ?? null });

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
    result = { booking, expires_at: booking.hold_expires_at.toISOString(), server_now: ctx.time.now().toISO(), resumed: true };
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
    ['bookings', input.idempotencyKey, requestHash, JSON.stringify(result)]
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

  const { rows: updated } = await client.query(
    `UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = $1,
        confirmed_at = COALESCE(confirmed_at, now()), updated_at = now(), version = version + 1
      WHERE id = $2 RETURNING *`,
    [paidCents, bookingId]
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

  const paymentStatus = fullyPaid ? 'paid' : newPaid > 0 ? 'processing' : booking.payment_status;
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

    const pkg = getPackage(config, booking.package_key);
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
      // 'expired') — reclaim the slot and confirm.
      await client.query('UPDATE booking_consumption SET active = true WHERE booking_id = $1', [bookingId]);
      const confirmed = await confirmBookingForPayment(client, bookingId, { paidCents });
      return { outcome: 'confirmed', booking: confirmed };
    }

    await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = $1', [bookingId]);
    // Record that the money WAS captured (paid_cents reflects what Stripe
    // actually took, independent of whether the booking got confirmed) so
    // the refund the caller is about to issue passes the
    // refund-never-exceeds-paid check instead of looking like a refund
    // against a booking that was never paid.
    await client.query(
      `UPDATE bookings SET state = CASE WHEN state = 'held' THEN 'expired' ELSE state END,
          paid_cents = $2, payment_status = 'paid', updated_at = now(), version = version + 1
        WHERE id = $1`,
      [bookingId, paidCents]
    );
    const { rows: finalRows } = await client.query('SELECT * FROM bookings WHERE id = $1', [bookingId]);
    return { outcome: 'refund_required', booking: finalRows[0] };
  });
}

export { transition, BOOKING_STATES, BOOKING_EVENTS } from './state-machine.js';
export { lazilyExpireHolds, sweepExpiredHolds, abandonHold } from './holds.js';
export { resolveConsumption, assertCapacityAvailable } from './capacity.js';
