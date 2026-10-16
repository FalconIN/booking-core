// Bug 10, payments-level: extra food was charged on arrival instead of at
// checkout. price() already guarantees charge_now_cents excludes
// `charge_at: arrival` lines (tests/unit/catalogue-price.test.js); this
// proves the payments module actually charges that number via Stripe —
// not booking.total_cents, which would silently include arrival lines.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { createOrReuseIntent } from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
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

function buildConfigWithFoodAddons(suffix) {
  const slotA = `slot_${suffix}`;
  const raw = {
    venue: { slug: 'foodtest', name: 'Food Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slotA, name: 'Slot', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'party_pkg', name: 'Party Package', pricing: { model: 'flat', flat_cents: 10000 },
        guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: true, addons: ['pizza', 'nuggets'],
      },
    ],
    addons: [
      { key: 'pizza', name: 'Pizza', unit_price_cents: 2000, charge_at: 'checkout', selection: 'single', variants: [{ key: 'margherita', name: 'Margherita', price_delta_cents: 0, dietary: [] }] },
      { key: 'nuggets', name: 'Nuggets collected on arrival', unit_price_cents: 1500, charge_at: 'arrival', selection: 'single', variants: [{ key: 'plain', name: 'Plain', price_delta_cents: 0, dietary: [] }] },
    ],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  };
  const config = validateVenueConfig(raw);
  return { config, configHash: computeConfigHash(config), slotA };
}

describe('payments-charge-at-checkout-arrival (bug 10, payments level)', () => {
  test('the created intent amount includes the checkout pizza but excludes the arrival-collected nuggets', async () => {
    const { config, configHash } = buildConfigWithFoodAddons('ck1');
    const time = createTimeService(config.venue.timezone);
    const ctx = { config, configHash, time };
    const adapter = createFakePaymentAdapter();

    const result = await createBooking(pool, ctx, {
      source: 'web', packageKey: 'party_pkg', localDate: '2026-11-14', localStart: '14:00', guests: { adults: 4, children: 0 },
      addons: [
        { addonKey: 'pizza', variants: [{ variantKey: 'margherita', quantity: 1 }] },
        { addonKey: 'nuggets', variants: [{ variantKey: 'plain', quantity: 1 }] },
      ],
    }, newCustomerActor('foodcheckout'));
    createdBookingIds.push(result.booking.id);

    // package (10000) + pizza (2000) = 12000 charged now; nuggets (1500) collected on arrival.
    assert.equal(result.booking.pricing_snapshot.charge_now_cents, 12000);
    assert.equal(result.booking.pricing_snapshot.collect_on_arrival_cents, 1500);
    assert.equal(result.booking.total_cents, 13500);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, result.booking.id);
    assert.equal(intent.amount, 12000, 'the Stripe intent must charge charge_now_cents, never total_cents');
  });
});
