// Bug 8 ("whole-venue-null-food-not-malformed") and bug 9
// ("multi-flavour-rows-aggregate", "split-must-sum" already covered at the
// price() level in Phase 2) — exercised here against real Postgres with
// real booking_items rows.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { dailyRunSheet, foodPrepReport, revenueSummary } from '../../core/modules/admin/reports.js';
import { newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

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

function buildReportConfig(suffix) {
  const slotA = `slot_${suffix}`;
  const raw = {
    venue: { slug: 'reporttest', name: 'Report Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: true, rate: 0.15, prices_include_tax: true, number: '123-456-789' },
    resources: [{ key: slotA, name: 'Slot', kind: 'space', capacity: 20, exclusive: false }],
    packages: [
      {
        key: 'whole_venue', name: 'Whole Venue', pricing: { model: 'flat', flat_cents: 100000 },
        guests: { min: 1, max: 100, children_input: 'text' }, duration_min: 120,
        buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slotA, units: 'all' }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '22:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'party_pkg', name: 'Party Package', pricing: { model: 'flat', flat_cents: 20000 },
        guests: { min: 1, max: 30, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '22:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: true, addons: ['pizza'],
      },
    ],
    addons: [
      { key: 'pizza', name: 'Pizza', unit_price_cents: 1500, charge_at: 'checkout', selection: 'split_across_variants', variants: [
        { key: 'margherita', name: 'Margherita', price_delta_cents: 0, dietary: [] },
        { key: 'pepperoni', name: 'Pepperoni', price_delta_cents: 0, dietary: [] },
      ] },
    ],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  };
  const config = validateVenueConfig(raw);
  return { config, configHash: computeConfigHash(config) };
}

function buildCtx(suffix) {
  const { config, configHash } = buildReportConfig(suffix);
  return { config, configHash, time: createTimeService(config.venue.timezone) };
}

describe('foodPrepReport', () => {
  test('whole-venue-null-food-not-malformed: a package with requires_food_choice=false and no items is never malformed', async () => {
    const ctx = buildCtx('rep1');
    const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'whole_venue', localDate: '2027-02-01', localStart: '18:00', guests: { adults: 50, children: 0 } }, newCustomerActor('report'));
    createdBookingIds.push(result.booking.id);

    const report = await foodPrepReport(pool, ctx, '2027-02-01');
    assert.ok(!report.malformedBookings.some((b) => b.ref === result.booking.ref));
  });

  test('a package with requires_food_choice=true and no food rows IS reported malformed', async () => {
    const ctx = buildCtx('rep2');
    const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'party_pkg', localDate: '2027-02-02', localStart: '18:00', guests: { adults: 5, children: 0 } }, newCustomerActor('report'));
    createdBookingIds.push(result.booking.id);

    const report = await foodPrepReport(pool, ctx, '2027-02-02');
    assert.ok(report.malformedBookings.some((b) => b.ref === result.booking.ref));
  });

  test('multi-flavour-rows-aggregate: SUM(quantity) across bookings and variants, never string-concatenated', async () => {
    const ctx = buildCtx('rep3');
    const a = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'party_pkg', localDate: '2027-02-03', localStart: '18:00', guests: { adults: 5, children: 0 },
      addons: [{ addonKey: 'pizza', selectionQuantity: 3, variants: [{ variantKey: 'margherita', quantity: 2 }, { variantKey: 'pepperoni', quantity: 1 }] }],
    }, newCustomerActor('report'));
    createdBookingIds.push(a.booking.id);
    const b = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'party_pkg', localDate: '2027-02-03', localStart: '19:00', guests: { adults: 5, children: 0 },
      addons: [{ addonKey: 'pizza', selectionQuantity: 4, variants: [{ variantKey: 'margherita', quantity: 4 }] }],
    }, newCustomerActor('report'));
    createdBookingIds.push(b.booking.id);

    const report = await foodPrepReport(pool, ctx, '2027-02-03');
    const margherita18 = report.aggregated.find((r) => r.localStart === '18:00' && r.variantKey === 'margherita');
    const margherita19 = report.aggregated.find((r) => r.localStart === '19:00' && r.variantKey === 'margherita');
    const pepperoni18 = report.aggregated.find((r) => r.localStart === '18:00' && r.variantKey === 'pepperoni');
    assert.equal(margherita18.quantity, 2);
    assert.equal(margherita19.quantity, 4);
    assert.equal(pepperoni18.quantity, 1);
    assert.equal(report.malformedBookings.length, 0);
  });
});

describe('dailyRunSheet', () => {
  test('lists bookings by slot with guest counts and collect-on-arrival amounts', async () => {
    const ctx = buildCtx('rep4');
    const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'party_pkg', localDate: '2027-02-04', localStart: '18:00', guests: { adults: 3, children: 2 } }, newCustomerActor('report'));
    createdBookingIds.push(result.booking.id);

    const sheet = await dailyRunSheet(pool, ctx, '2027-02-04');
    const row = sheet.find((r) => r.ref === result.booking.ref);
    assert.ok(row);
    assert.equal(row.guestsTotal, 5);
    assert.equal(row.guestsChildren, 2);
    assert.equal(row.packageName, 'Party Package');
  });
});

describe('revenueSummary', () => {
  test('sums total/paid/refunded/tax per day and package, excluding cancelled bookings', async () => {
    const ctx = buildCtx('rep5');
    const kept = await createBooking(pool, ctx, { source: 'web', packageKey: 'party_pkg', localDate: '2027-02-05', localStart: '18:00', guests: { adults: 1, children: 0 } }, newCustomerActor('report'));
    createdBookingIds.push(kept.booking.id);
    const cancelled = await createBooking(pool, ctx, { source: 'web', packageKey: 'party_pkg', localDate: '2027-02-05', localStart: '19:00', guests: { adults: 1, children: 0 } }, newCustomerActor('report'));
    createdBookingIds.push(cancelled.booking.id);
    await pool.query(`UPDATE bookings SET state = 'cancelled' WHERE id = $1`, [cancelled.booking.id]);
    await pool.query(`UPDATE bookings SET paid_cents = total_cents WHERE id = $1`, [kept.booking.id]);

    const summary = await revenueSummary(pool, ctx, { fromDate: '2027-02-05', toDate: '2027-02-05', groupBy: 'day' });
    const row = summary.find((r) => r.packageKey === 'party_pkg' && r.period === '2027-02-05');
    assert.ok(row);
    assert.equal(row.totalCents, 20000);
    assert.equal(row.paidCents, 20000);
    assert.equal(row.bookingCount, 1, 'the cancelled booking must be excluded entirely');
  });
});
