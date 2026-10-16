// Bug 15 (part 2): Whole Venue Hire rules — day/window and guest-limit
// rules must be enforced server-side, not just hinted at client-side.
// `restricted_pkg` in the fixture is only offered Monday 09:00-10:00.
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

describe('package-availability-window-enforced', () => {
  test('succeeds inside the declared day/window', async () => {
    const { ctx } = buildCtx();
    // 2026-11-30 is a Monday.
    const result = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'restricted_pkg', localDate: '2026-11-30', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('inwindow'));
    createdBookingIds.push(result.booking.id);
    assert.equal(result.booking.state, 'held');
  });

  test('rejects a day outside the declared availability (Tuesday, package only offered Monday)', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'restricted_pkg', localDate: '2026-12-01', localStart: '09:00', guests: { adults: 1, children: 0 },
      }, newCustomerActor('wrongday')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );
  });

  test('rejects a time outside the declared window on an otherwise-valid day', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'restricted_pkg', localDate: '2026-11-30', localStart: '14:00', guests: { adults: 1, children: 0 },
      }, newCustomerActor('wrongtime')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );
  });

  test('rejects a guest count above the package maximum, even on a valid day/window', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'restricted_pkg', localDate: '2026-11-30', localStart: '09:00', guests: { adults: 11, children: 0 },
      }, newCustomerActor('toomany')),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });
});
