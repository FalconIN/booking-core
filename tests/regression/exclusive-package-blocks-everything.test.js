// Bug 15 (part 1): Whole Venue Hire rules — exclusive consumption must
// block absolutely everything else in the venue for that time, not just
// other whole-venue bookings. `consumes: [{ resource: "*", units: "all" }]`
// expands to every resource, each marked exclusive regardless of that
// resource's own `exclusive` flag.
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

describe('exclusive-package-blocks-everything', () => {
  test('a whole-venue booking blocks an unrelated package on a different resource at an overlapping time', async () => {
    const { ctx } = buildCtx({ slotACapacity: 50, slotBCapacity: 50 });

    const wholeVenue = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'whole_venue_pkg', localDate: '2026-12-13', localStart: '17:00', guests: { adults: 100, children: 0 },
    }, newCustomerActor('wholevenue'));
    createdBookingIds.push(wholeVenue.booking.id);

    // simple_pkg only consumes slot_a (plenty of spare capacity, 50), but
    // the whole-venue hire's exclusive "*" consumption must still block it.
    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'simple_pkg', localDate: '2026-12-13', localStart: '17:30', guests: { adults: 1, children: 0 },
      }, newCustomerActor('unrelated')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );
  });

  test('conversely, an existing ordinary booking blocks a later whole-venue hire over the same time', async () => {
    const { ctx } = buildCtx({ slotACapacity: 50, slotBCapacity: 50 });

    const ordinary = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-12-14', localStart: '17:30', guests: { adults: 1, children: 0 },
    }, newCustomerActor('ordinary'));
    createdBookingIds.push(ordinary.booking.id);

    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'whole_venue_pkg', localDate: '2026-12-14', localStart: '17:00', guests: { adults: 100, children: 0 },
      }, newCustomerActor('wholevenue2')),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );
  });
});
