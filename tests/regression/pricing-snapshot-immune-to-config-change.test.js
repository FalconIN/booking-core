// Hard rule: a booking's price is frozen at booking time. Changing the venue
// config afterwards (new price, new refund policy) must not alter what an
// existing booking owes, what its payment intent charges, or what its
// run-sheet and cancel quote say.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking, quoteCancel } from '../../core/modules/booking/index.js';
import { createOrReuseIntent } from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
import { dailyRunSheet } from '../../core/modules/admin/reports.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const ids = [];
const sfx = Date.now().toString(36);

const build = (flatCents, refundPercent) => validateVenueConfig({
  venue: { slug: 'snaptest', name: 'Snapshot Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: `slot_snap_${sfx}`, name: 'Room', kind: 'space', capacity: 10, exclusive: false }],
  packages: [{
    key: 'p', name: 'P', pricing: { model: 'flat', flat_cents: flatCents }, guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
    buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: `slot_snap_${sfx}`, units: 1 }],
    availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 1000 },
    requires_food_choice: false, addons: [],
  }],
  addons: [],
  payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
  policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: refundPercent }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
  theme: 'plain',
});
const ctxFor = (config) => ({ config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) });

before(() => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});
after(async () => {
  await cleanupBookings(migratePool, ids);
  await pool.end();
  await migratePool.end();
});

test('pricing-snapshot-immune-to-config-change', async () => {
  const before = ctxFor(build(5000, 100));
  const { booking } = await createBooking(pool, before, { source: 'admin', packageKey: 'p', localDate: '2027-11-01', localStart: '10:00', guests: { adults: 2, children: 0 }, noExpiry: true, customer: { name: 'Snap Demo' } }, { uid: 'snap', role: 'admin' });
  ids.push(booking.id);
  assert.equal(booking.total_cents, 5000);
  await pool.query("UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1", [booking.id]);

  // The venue now charges 9000 and refunds nothing. The existing booking must not notice.
  const after = ctxFor(build(9000, 0));
  assert.notEqual(after.configHash, before.configHash);

  const row = (await pool.query('SELECT total_cents, config_hash, pricing_snapshot FROM bookings WHERE id = $1', [booking.id])).rows[0];
  assert.equal(row.total_cents, 5000);
  assert.equal(row.config_hash, before.configHash, 'the booking remembers the config version it was priced under');
  assert.equal(row.pricing_snapshot.total_cents, 5000);

  const adapter = createFakePaymentAdapter();
  await pool.query("UPDATE bookings SET payment_status = 'unpaid', paid_cents = 0 WHERE id = $1", [booking.id]);
  const { intent } = await createOrReuseIntent(pool, after, adapter, booking.id);
  assert.equal(intent.amount, 5000, 'the intent charges the snapshot, not today\'s price');

  await pool.query("UPDATE bookings SET payment_status = 'paid', paid_cents = total_cents WHERE id = $1", [booking.id]);
  const quote = await quoteCancel(pool, after, booking.id, { uid: 'snap', role: 'admin' });
  assert.equal(quote.refundCents, 0, 'cancel quote follows the CURRENT refund policy for a cancellation made now (0%), applied to the amount actually paid (5000), not a repriced total');
  assert.equal((await dailyRunSheet(pool, after, '2027-11-01'))[0].collectOnArrivalCents, 0);
});
