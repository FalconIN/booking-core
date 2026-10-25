// A booking attempt that fails must leave nothing behind.
//
// An admin or walk-in booking creates a customer row from the details typed in.
// That used to happen before the transaction, so the most ordinary failure of
// all — someone else took the slot — committed a customer holding that person's
// name, email and phone for a booking that never existed. Those rows then sat
// in the admin's customer list and in any data export, forever.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../core/lib/db.js';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const created = [];
const sfx = Date.now().toString(36);
const room = `room_orphan_${sfx}`;

// Capacity 1 and exclusive, so the second booking of a slot always loses.
const config = validateVenueConfig({
  venue: { slug: 'orphantest', name: 'Orphan Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: room, name: 'Room', kind: 'room', capacity: 1, exclusive: true }],
  packages: [{
    key: 'party', name: 'Party', pricing: { model: 'flat', flat_cents: 10000 },
    guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 60,
    buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: room, units: 'all' }],
    availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 2000 },
    requires_food_choice: false, addons: [],
  }],
  addons: [],
  payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
  policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 50, refund: [{ hours_before: 0, percent: 100 }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
});
const ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
const staff = { uid: `orphan-admin-${sfx}`, role: 'admin' };

const countCustomers = async (email) => (await pool.query('SELECT count(*)::int AS n FROM customers WHERE email = $1', [email])).rows[0].n;

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});
after(async () => {
  await cleanupBookings(migratePool, created);
  await migratePool.query("DELETE FROM customers WHERE email LIKE $1", [`%orphan-${sfx}%`]);
  await pool.end();
  await migratePool.end();
});

describe('a booking that fails leaves no customer behind', () => {
  test('a slot taken by someone else does not commit the loser\'s details', async () => {
    const date = '2030-03-11';
    const winner = `orphan-${sfx}-winner@example.invalid`;
    const loser = `orphan-${sfx}-loser@example.invalid`;

    const { booking } = await createBooking(pool, ctx, {
      source: 'admin', packageKey: 'party', localDate: date, localStart: '10:00',
      guests: { adults: 2, children: 0 }, noExpiry: true,
      customer: { name: 'Winner', email: winner, phone: '021 555 0001' },
    }, staff);
    created.push(booking.id);
    assert.equal(await countCustomers(winner), 1, 'the booking that succeeded has its customer');

    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'admin', packageKey: 'party', localDate: date, localStart: '10:00',
        guests: { adults: 2, children: 0 }, noExpiry: true,
        customer: { name: 'Loser', email: loser, phone: '021 555 0002' },
      }, staff),
      /SLOT_UNAVAILABLE|exclusively|capacity/i
    );

    assert.equal(await countCustomers(loser), 0, 'the failed attempt stored nobody');
  });

  test('an unoffered time does not commit the details either', async () => {
    const nobody = `orphan-${sfx}-closed@example.invalid`;
    await assert.rejects(
      createBooking(pool, ctx, {
        source: 'admin', packageKey: 'party', localDate: '2030-03-12', localStart: '23:00',
        guests: { adults: 2, children: 0 }, noExpiry: true,
        customer: { name: 'Too late', email: nobody, phone: '021 555 0003' },
      }, staff),
      /SLOT_UNAVAILABLE|not offered/i
    );
    assert.equal(await countCustomers(nobody), 0);
  });

  test('a booking that succeeds still creates exactly one customer', async () => {
    const email = `orphan-${sfx}-${randomUUID().slice(0, 6)}@example.invalid`;
    const { booking } = await createBooking(pool, ctx, {
      source: 'admin', packageKey: 'party', localDate: '2030-03-13', localStart: '11:00',
      guests: { adults: 1, children: 0 }, noExpiry: true,
      customer: { name: 'Fine', email, phone: '021 555 0004' },
    }, staff);
    created.push(booking.id);
    assert.equal(await countCustomers(email), 1);
  });
});
