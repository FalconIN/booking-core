// Bug 20: NZ daylight saving would shift slot times. Required behaviour:
// all local-time handling lives in time.js (verified at the unit level in
// tests/unit/time.test.js); this is the booking-engine-level regression —
// a real createBooking() call across both 2026 NZ DST transitions must
// still produce a booking whose elapsed duration (ends_at - starts_at, in
// real UTC time) exactly matches duration_min, and whose stored
// local_date/local_start round-trip back to what was requested.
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

describe('dst-boundaries-nz', () => {
  // 2027-04-04: NZDT ends (clocks go back an hour at 3am -> 2am).
  // 2027-09-26: NZDT begins (clocks go forward an hour at 2am -> 3am).
  // (Both the next occurrences of each transition after "today" — createBooking
  // enforces lead time against the real clock, so these must be future dates.)
  for (const [label, localDate] of [['autumn (NZDT ends)', '2027-04-04'], ['spring (NZDT begins)', '2027-09-26']]) {
    test(`${label}: a 90-minute booking straddling the transition hour still has a 90-minute real duration`, async () => {
      const { ctx } = buildCtx();
      const result = await createBooking(pool, ctx, {
        source: 'web', packageKey: 'ninety_min_pkg', localDate, localStart: '01:30', guests: { adults: 1, children: 0 },
      }, newCustomerActor('dst'));
      createdBookingIds.push(result.booking.id);

      const { rows } = await pool.query('SELECT starts_at, ends_at, local_date, local_start FROM bookings WHERE id = $1', [result.booking.id]);
      const { starts_at, ends_at } = rows[0];
      const realDurationMin = (ends_at.getTime() - starts_at.getTime()) / 60000;
      assert.equal(realDurationMin, 90, `real elapsed duration must be exactly 90 minutes regardless of the DST transition, got ${realDurationMin}`);

      const { localDate: roundTrippedDate, localTime: roundTrippedStart } = ctx.time.utcToLocal(starts_at);
      assert.equal(roundTrippedDate, localDate);
      assert.equal(roundTrippedStart, '01:30');
    });
  }

  test('a booking on each side of the transition still has the correct local weekday', () => {
    const { ctx } = buildCtx();
    assert.equal(ctx.time.localWeekday('2027-04-04'), 'sun');
    assert.equal(ctx.time.localWeekday('2027-09-26'), 'sun');
  });
});
