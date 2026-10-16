// Bug 1: an admin-created booking did not block the slot, so it was
// double-booked. Required behaviour: admin, phone and import bookings use
// the same createBooking() and the same capacity check as web — no other
// insert path exists.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { buildCtx, newCustomerActor, newStaffActor, cleanupBookings } from '../helpers/booking-fixtures.js';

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

describe('admin-booking-blocks-slot', () => {
  test('an admin-created (phone/walk-in) booking blocks the same slot for a later web customer', async () => {
    const { ctx } = buildCtx({ slotACapacity: 1 });
    const adminActor = newStaffActor('admin');

    const adminBooking = await createBooking(pool, ctx, {
      source: 'admin', packageKey: 'simple_pkg', localDate: '2026-11-09', localStart: '14:00',
      guests: { adults: 2, children: 0 }, customer: { name: 'Phone Booking', phone: '+6421111111' },
    }, adminActor);
    createdBookingIds.push(adminBooking.booking.id);

    const webActor = newCustomerActor('webcust');
    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-09', localStart: '14:00',
        guests: { adults: 1, children: 0 },
      }, webActor),
      (err) => err.code === 'SLOT_UNAVAILABLE' && err.status === 409
    );
  });

  test('an import booking blocks the same slot for a later admin booking', async () => {
    const { ctx } = buildCtx({ slotACapacity: 1 });
    const adminActor = newStaffActor('admin');

    const importBooking = await createBooking(pool, ctx, {
      source: 'import', packageKey: 'simple_pkg', localDate: '2026-11-10', localStart: '10:00',
      guests: { adults: 1, children: 0 }, customer: { name: 'Imported Customer' },
    }, adminActor);
    createdBookingIds.push(importBooking.booking.id);

    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'admin', packageKey: 'simple_pkg', localDate: '2026-11-10', localStart: '10:00',
        guests: { adults: 1, children: 0 }, customer: { name: 'Another Walk-in' },
      }, adminActor),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );
  });
});
