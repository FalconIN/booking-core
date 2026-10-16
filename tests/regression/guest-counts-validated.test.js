// Bug 16: the children input changed from a stepper to a text box, and
// the (client-side-only) validation stopped catching bad input. Required
// behaviour: the server validates guest counts regardless of what widget
// collected them — integers only, children not above total, within the
// package's min/max — at the booking-engine level, not just in price().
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

describe('guest-counts-validated', () => {
  const baseInput = { source: 'web', packageKey: 'simple_pkg', localDate: '2026-12-21', localStart: '09:00' };

  test('rejects a non-integer adult count (e.g. a text box sending a decimal string coerced to a float)', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, { ...baseInput, guests: { adults: 2.5, children: 0 } }, newCustomerActor('badguests')),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  test('rejects a non-integer children count (e.g. a text box sending a string instead of a stepper sending a number)', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, { ...baseInput, guests: { adults: 1, children: '2' } }, newCustomerActor('badguests')),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  test('rejects a negative child count', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, { ...baseInput, guests: { adults: 1, children: -1 } }, newCustomerActor('badguests')),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  test('rejects a total above the package maximum (simple_pkg max is 10)', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, { ...baseInput, guests: { adults: 11, children: 0 } }, newCustomerActor('badguests')),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  test('rejects a total below the package minimum (0 guests)', async () => {
    const { ctx } = buildCtx();
    await assert.rejects(
      createBooking(pool, ctx, { ...baseInput, guests: { adults: 0, children: 0 } }, newCustomerActor('badguests')),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  test('a valid guest count within limits still succeeds', async () => {
    const { ctx } = buildCtx();
    const result = await createBooking(pool, ctx, { ...baseInput, guests: { adults: 3, children: 2 } }, newCustomerActor('goodguests'));
    createdBookingIds.push(result.booking.id);
    assert.equal(result.booking.guests_total, 5);
    assert.equal(result.booking.guests_children, 2);
  });
});
