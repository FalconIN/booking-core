// Bug 3: orphaned slot locks blocked real customers. Required behaviour:
// every hold expires; lazy expiry happens in the write path itself, so a
// stale hold can never block — whether or not the worker's sweeper has run.
// This test never calls sweepExpiredHolds: it manually backdates a hold's
// hold_expires_at (simulating "time has passed") and proves a second
// customer can still book the same slot.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { buildCtx, newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

describe('orphaned-hold-never-blocks', () => {
  test('a new customer can book a slot held by an already-expired (un-swept) hold', async () => {
    const { ctx } = buildCtx({ slotACapacity: 1 });
    const firstActor = newCustomerActor('orphan1');

    const first = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-23', localStart: '16:00',
      guests: { adults: 1, children: 0 },
    }, firstActor);
    createdBookingIds.push(first.booking.id);
    assert.equal(first.booking.state, 'held');

    // Simulate time passing without the sweeper ever running: backdate
    // hold_expires_at directly, leaving state='held' (exactly what an
    // un-swept expired hold looks like).
    await pool.query(
      `UPDATE bookings SET hold_expires_at = now() - interval '1 hour' WHERE id = $1`,
      [first.booking.id]
    );

    const secondActor = newCustomerActor('orphan2');
    const second = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-23', localStart: '16:00',
      guests: { adults: 1, children: 0 },
    }, secondActor);
    createdBookingIds.push(second.booking.id);
    assert.equal(second.booking.state, 'held');

    const { rows } = await pool.query('SELECT state FROM bookings WHERE id = $1', [first.booking.id]);
    assert.equal(rows[0].state, 'expired', 'the stale hold should have been lazily expired as a side effect');
  });
});
