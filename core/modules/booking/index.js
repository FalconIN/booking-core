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
import { badRequest, forbidden, conflict, rateLimited, AppError, ErrorCodes } from '../../lib/errors.js';
import { withTransaction, lockResourcesInOrder } from '../../lib/db.js';
import { resolveConsumption, bufferedRange, assertCapacityAvailable } from './capacity.js';
import { lazilyExpireHolds } from './holds.js';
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

export { transition, BOOKING_STATES, BOOKING_EVENTS } from './state-machine.js';
export { lazilyExpireHolds, sweepExpiredHolds, abandonHold } from './holds.js';
export { resolveConsumption, assertCapacityAvailable } from './capacity.js';
