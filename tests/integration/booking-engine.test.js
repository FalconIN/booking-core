// Exercises createBooking/requestHold against real Postgres: web, admin and
// import paths, pricing_snapshot/config_hash, idempotency, and the
// all-inserts-go-through-createBooking groundwork (nothing here inserts
// into bookings/booking_consumption except through the module's own
// exported functions).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { createPool } from '../../core/lib/db.js';
import { createBooking, requestHold, listAvailability } from '../../core/modules/booking/index.js';
import { buildCtx, newCustomerActor, newStaffActor, cleanupBookings } from '../helpers/booking-fixtures.js';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_MIGRATE_DATABASE_URL = process.env.TEST_MIGRATE_DATABASE_URL;
let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL must be set to run integration tests');
  if (!TEST_MIGRATE_DATABASE_URL) throw new Error('TEST_MIGRATE_DATABASE_URL must be set to run integration tests (used for teardown only)');
  pool = createPool({ connectionString: TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

function nextMonday(fromIso = '2026-11-02') {
  return fromIso; // a fixed future Monday; packages in the fixture allow any weekday/time.
}

describe('createBooking: web path', () => {
  test('creates a held booking with a pricing_snapshot and config_hash tied to the booking', async () => {
    const { ctx } = buildCtx();
    const actor = newCustomerActor('web');
    const result = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '10:00',
      guests: { adults: 2, children: 1 },
    }, actor);
    createdBookingIds.push(result.booking.id);

    assert.equal(result.booking.state, 'held');
    assert.equal(result.booking.payment_status, 'unpaid');
    assert.equal(result.booking.source, 'web');
    assert.equal(result.booking.config_hash, ctx.configHash);
    assert.ok(result.booking.pricing_snapshot);
    assert.equal(result.booking.pricing_snapshot.total_cents, 5000);
    assert.ok(result.expires_at);
    assert.ok(result.server_now);
  });

  test('rejects an unknown package', async () => {
    const { ctx } = buildCtx();
    const actor = newCustomerActor('web');
    await assert.rejects(
      createBooking(pool, ctx, { source: 'web', packageKey: 'does_not_exist', localDate: nextMonday(), localStart: '10:00', guests: { adults: 1, children: 0 } }, actor),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  test('a staff actor cannot create a "web" source booking', async () => {
    const { ctx } = buildCtx();
    const actor = newStaffActor('staff');
    await assert.rejects(
      createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '10:00', guests: { adults: 1, children: 0 } }, actor),
      (err) => err.code === 'FORBIDDEN'
    );
  });
});

describe('createBooking: admin path', () => {
  test('bug 1 groundwork — admin create goes through createBooking with a walk-in customer', async () => {
    const { ctx } = buildCtx();
    const actor = newStaffActor('admin');
    const result = await createBooking(pool, ctx, {
      source: 'admin', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '11:00',
      guests: { adults: 3, children: 0 }, customer: { name: 'Walk-in Wendy', phone: '+6421000000' },
      noExpiry: true,
    }, actor);
    createdBookingIds.push(result.booking.id);

    assert.equal(result.booking.source, 'admin');
    assert.equal(result.booking.created_by, actor.uid);
    assert.equal(result.expires_at, null);
  });

  test('a customer-role actor cannot create an "admin" source booking', async () => {
    const { ctx } = buildCtx();
    const actor = newCustomerActor('web');
    await assert.rejects(
      createBooking(pool, ctx, { source: 'admin', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '12:00', guests: { adults: 1, children: 0 }, customer: { name: 'x' } }, actor),
      (err) => err.code === 'FORBIDDEN'
    );
  });
});

describe('createBooking: import path', () => {
  test('creates a booking tagged source=import against an existing customerId', async () => {
    const { ctx } = buildCtx();
    const adminActor = newStaffActor('admin');
    const first = await createBooking(pool, ctx, {
      source: 'admin', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '13:00',
      guests: { adults: 1, children: 0 }, customer: { name: 'Existing Customer' },
    }, adminActor);
    createdBookingIds.push(first.booking.id);

    const imported = await createBooking(pool, ctx, {
      source: 'import', packageKey: 'ninety_min_pkg', localDate: nextMonday(), localStart: '15:00',
      guests: { adults: 2, children: 0 }, customerId: first.booking.customer_id,
    }, adminActor);
    createdBookingIds.push(imported.booking.id);

    assert.equal(imported.booking.source, 'import');
    assert.equal(imported.booking.customer_id, first.booking.customer_id);
  });
});

describe('requestHold: idempotency', () => {
  test('same Idempotency-Key and same body returns the original response', async () => {
    const { ctx } = buildCtx();
    const actor = newCustomerActor('idem');
    const input = { source: 'web', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '20:00', guests: { adults: 1, children: 0 }, idempotencyKey: `idem-${actor.uid}` };
    const first = await requestHold(pool, ctx, input, actor);
    createdBookingIds.push(first.booking.id);
    const second = await requestHold(pool, ctx, input, actor);
    assert.equal(second.booking.id, first.booking.id);
  });

  test('same Idempotency-Key with a different body returns 422 IDEMPOTENCY_MISMATCH', async () => {
    const { ctx } = buildCtx();
    const actor = newCustomerActor('idem');
    const key = `idem-${actor.uid}`;
    const first = await requestHold(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '21:00', guests: { adults: 1, children: 0 }, idempotencyKey: key }, actor);
    createdBookingIds.push(first.booking.id);
    await assert.rejects(
      requestHold(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '21:00', guests: { adults: 2, children: 0 }, idempotencyKey: key }, actor),
      (err) => err.code === 'IDEMPOTENCY_MISMATCH' && err.status === 422
    );
  });
});

describe('booking ref', () => {
  test('is a 6-character unambiguous ref', async () => {
    const { ctx } = buildCtx();
    const actor = newCustomerActor('ref');
    const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: nextMonday(), localStart: '09:00', guests: { adults: 1, children: 0 } }, actor);
    createdBookingIds.push(result.booking.id);
    assert.match(result.booking.ref, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  });
});

// A slot picker wants to say "nearly full", and the capacity check already
// knows the answer — it has to, to decide whether the slot can be had at all.
// Handing that number back is what lets the venue's flow mark a tee time
// without running the same queries a second time.
describe('listAvailability reports how much room is left', () => {
  test('remaining falls as the slot fills, and the slot disappears when it is full', async () => {
    const { ctx } = buildCtx();
    const date = '2027-03-08';
    const at = '12:00';

    const before = await listAvailability(pool, ctx, { packageKey: 'capacity_five_pkg', localDate: date, guestsTotal: 1 });
    const slotBefore = before.find((s) => s.localStart === at);
    // Capacity 5, this package takes 1 unit per booking, so one more booking
    // leaves 4 behind it.
    assert.equal(slotBefore.remaining, 4);

    for (let i = 0; i < 4; i += 1) {
      const { booking } = await createBooking(pool, ctx, {
        source: 'admin', packageKey: 'capacity_five_pkg', localDate: date, localStart: at,
        guests: { adults: 1, children: 0 }, noExpiry: true,
        customer: { name: `Filler ${i}`, email: `fill-${i}-${Date.now()}@example.invalid`, phone: '021 555 0001' },
      }, newStaffActor());
      createdBookingIds.push(booking.id);
    }

    const nearlyFull = await listAvailability(pool, ctx, { packageKey: 'capacity_five_pkg', localDate: date, guestsTotal: 1 });
    assert.equal(nearlyFull.find((s) => s.localStart === at).remaining, 0, 'one place left, and this booking would take it');

    const { booking: last } = await createBooking(pool, ctx, {
      source: 'admin', packageKey: 'capacity_five_pkg', localDate: date, localStart: at,
      guests: { adults: 1, children: 0 }, noExpiry: true,
      customer: { name: 'Last', email: `last-${Date.now()}@example.invalid`, phone: '021 555 0002' },
    }, newStaffActor());
    createdBookingIds.push(last.id);

    const full = await listAvailability(pool, ctx, { packageKey: 'capacity_five_pkg', localDate: date, guestsTotal: 1 });
    assert.equal(full.find((s) => s.localStart === at), undefined, 'a full slot is not offered at all');
  });

  test('a package that takes the venue exclusively reports no number', async () => {
    const { ctx } = buildCtx();
    const slots = await listAvailability(pool, ctx, { packageKey: 'whole_venue_pkg', localDate: '2027-03-08', guestsTotal: 20 });
    assert.ok(slots.length > 0, 'the whole-venue package is offered on a Monday evening');
    assert.equal(slots[0].remaining, null, '"how many more fit" is not a question with an answer here');
  });
});
