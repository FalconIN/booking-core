// Bug 9: multi-flavour pizza orders broke food-prep totals. A split selection
// must sum EXACTLY to the quantity; each variant is its own booking_items row
// (never a concatenated string); reports use SUM(quantity). End to end through
// createBooking, not just the pure price() function.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { foodPrepReport } from '../../core/modules/admin/reports.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
let ctx;
const ids = [];
const sfx = Date.now().toString(36);

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
  const slot = `slot_split_${sfx}`;
  const config = validateVenueConfig({
    venue: { slug: 'splittest', name: 'Split Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slot, name: 'Room', kind: 'space', capacity: 50, exclusive: false }],
    packages: [{
      key: 'party', name: 'Party', pricing: { model: 'per_guest', per_guest_cents: 1000 }, guests: { min: 1, max: 40, children_input: 'stepper' }, duration_min: 60,
      buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slot, units: 1 }],
      availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 1000 },
      requires_food_choice: true, addons: ['pizza'],
    }],
    addons: [{ key: 'pizza', name: 'Pizza', unit_price_cents: 2000, charge_at: 'checkout', selection: 'split_across_variants', variants: [
      { key: 'margherita', name: 'Margherita', price_delta_cents: 0, dietary: [] },
      { key: 'hawaiian', name: 'Hawaiian', price_delta_cents: 100, dietary: [] },
    ] }],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  });
  ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
});
after(async () => {
  await cleanupBookings(migratePool, ids);
  await pool.end();
  await migratePool.end();
});

const actor = { uid: 'split-test', role: 'admin' };
const book = (date, variants, selectionQuantity = 5) => createBooking(pool, ctx, {
  source: 'admin', packageKey: 'party', localDate: date, localStart: '10:00', guests: { adults: 5, children: 0 }, noExpiry: true, customer: { name: 'Split Demo' },
  addons: [{ addonKey: 'pizza', selectionQuantity, variants }],
}, actor);

test('split-must-sum: a split that does not add up is rejected and nothing is written', async () => {
  const before = (await pool.query('SELECT count(*)::int AS n FROM bookings WHERE local_date = $1 AND package_key = $2', ['2027-10-04', 'party'])).rows[0].n;
  await assert.rejects(book('2027-10-04', [{ variantKey: 'margherita', quantity: 2 }, { variantKey: 'hawaiian', quantity: 2 }]), /sum exactly to 5/);
  await assert.rejects(book('2027-10-04', [{ variantKey: 'margherita', quantity: 3 }, { variantKey: 'hawaiian', quantity: 3 }]), /sum exactly to 5/);
  const after = (await pool.query('SELECT count(*)::int AS n FROM bookings WHERE local_date = $1 AND package_key = $2', ['2027-10-04', 'party'])).rows[0].n;
  assert.equal(after, before);
});

test('split-must-sum: an exact split stores one row per variant, and the food-prep report SUMs quantities across bookings', async () => {
  const a = await book('2027-10-05', [{ variantKey: 'margherita', quantity: 3 }, { variantKey: 'hawaiian', quantity: 2 }]);
  const b = await book('2027-10-05', [{ variantKey: 'margherita', quantity: 1 }, { variantKey: 'hawaiian', quantity: 4 }]);
  ids.push(a.booking.id, b.booking.id);
  const { rows } = await pool.query('SELECT variant_key, quantity FROM booking_items WHERE booking_id = $1 ORDER BY variant_key', [a.booking.id]);
  assert.deepEqual(rows.map((r) => [r.variant_key, r.quantity]), [['hawaiian', 2], ['margherita', 3]]);
  const report = await foodPrepReport(pool, ctx, '2027-10-05');
  const total = (v) => report.aggregated.filter((r) => r.variantKey === v).reduce((n, r) => n + r.quantity, 0);
  assert.equal(total('margherita'), 4);
  assert.equal(total('hawaiian'), 6);
  assert.deepEqual(report.malformedBookings, []);
});
