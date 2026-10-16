// Bug 14: non-hour slots (1h30) mishandled. Required behaviour: time-range
// overlap everywhere, regardless of duration — a 90-minute booking must
// block anything that overlaps it and nothing that doesn't, including
// back-to-back bookings that merely touch at the boundary.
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

describe('overlapping-durations-block-correctly', () => {
  test('a 90-minute booking (09:00-10:30) blocks overlapping 60-minute attempts but not adjacent ones', async () => {
    const { ctx } = buildCtx({ slotACapacity: 1 });
    const date = '2026-12-07';

    const ninety = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'ninety_min_pkg', localDate: date, localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('ninety'));
    createdBookingIds.push(ninety.booking.id);

    // Overlaps the tail end (10:00-11:00 overlaps 09:00-10:30).
    await assert.rejects(
      createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: date, localStart: '10:00', guests: { adults: 1, children: 0 } }, newCustomerActor('overlap-tail')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );

    // Overlaps the front end (08:30-09:30 overlaps 09:00-10:30).
    await assert.rejects(
      createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: date, localStart: '08:30', guests: { adults: 1, children: 0 } }, newCustomerActor('overlap-head')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );

    // Fully contained within the 90-minute window.
    await assert.rejects(
      createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: date, localStart: '09:30', guests: { adults: 1, children: 0 } }, newCustomerActor('overlap-mid')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );

    // Back-to-back, ending exactly when the 90-minute booking starts — no overlap.
    const before = await createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: date, localStart: '08:00', guests: { adults: 1, children: 0 } }, newCustomerActor('before'));
    createdBookingIds.push(before.booking.id);

    // Back-to-back, starting exactly when the 90-minute booking ends — no overlap.
    const after = await createBooking(pool, ctx, { source: 'web', packageKey: 'simple_pkg', localDate: date, localStart: '10:30', guests: { adults: 1, children: 0 } }, newCustomerActor('after'));
    createdBookingIds.push(after.booking.id);
  });
});
