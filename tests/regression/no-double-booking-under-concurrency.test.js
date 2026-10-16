// Bug 2: two customers booked the same slot. Required behaviour: capacity
// enforced in one transaction with advisory locks, plus the exclusion
// constraint for exclusive resources. This fires 50 truly parallel requests
// at a 5-unit resource for the identical slot and asserts exactly 5 succeed
// and the remaining 45 get 409 SLOT_UNAVAILABLE — no more, no fewer. The
// phase gate requires this to run 50 times in a loop with zero flakes
// (see STATUS.md / scripts used for that run).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { buildCtx, newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL, max: 60 });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

describe('no-double-booking-under-concurrency', () => {
  test('exactly the available capacity succeeds under 50 truly parallel requests', async () => {
    const CAPACITY = 5;
    const CONCURRENCY = 50;
    const { ctx } = buildCtx({ slotBCapacity: CAPACITY });

    const attempts = Array.from({ length: CONCURRENCY }, () =>
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'capacity_five_pkg', localDate: '2026-11-16', localStart: '18:00',
        guests: { adults: 1, children: 0 },
      }, newCustomerActor('concurrent'))
    );

    const results = await Promise.allSettled(attempts);
    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');

    for (const r of succeeded) createdBookingIds.push(r.value.booking.id);

    assert.equal(succeeded.length, CAPACITY, `expected exactly ${CAPACITY} to succeed, got ${succeeded.length}`);
    assert.equal(failed.length, CONCURRENCY - CAPACITY);
    assert.ok(failed.every((r) => r.reason.code === 'SLOT_UNAVAILABLE'), 'every rejection must be SLOT_UNAVAILABLE, not a crash');

    const refs = new Set(succeeded.map((r) => r.value.booking.ref));
    assert.equal(refs.size, CAPACITY, 'every successful booking must have a distinct ref');
  });
});
