// Bug 11: customers wanted Afterpay. Required behaviour: Afterpay is
// offered only when enabled in config AND the total is within Stripe's
// NZD range, with a graceful fallback to card otherwise. The pure
// eligibility rule is unit-tested (tests/unit/payments-pure.test.js); this
// proves createOrReuseIntent actually wires that rule into the real
// payment_method_types sent to the provider.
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

function buildConfig({ suffix, afterpayEnabled, flatCents }) {
  const slotA = `slot_${suffix}`;
  const raw = {
    venue: { slug: 'aptest', name: 'Afterpay Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slotA, name: 'Slot', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'ap_pkg', name: 'Afterpay Package', pricing: { model: 'flat', flat_cents: flatCents },
        guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
    ],
    addons: [],
    payments: { options: afterpayEnabled ? ['full', 'afterpay'] : ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  };
  const config = validateVenueConfig(raw);
  return { config, configHash: computeConfigHash(config) };
}

async function makeIntent(suffix, { afterpayEnabled, flatCents }) {
  const { config, configHash } = buildConfig({ suffix, afterpayEnabled, flatCents });
  const time = createTimeService(config.venue.timezone);
  const ctx = { config, configHash, time };
  const adapter = createFakePaymentAdapter();
  const result = await createBooking(pool, ctx, {
    source: 'web', packageKey: 'ap_pkg', localDate: '2026-11-15', localStart: '14:00', guests: { adults: 1, children: 0 },
  }, newCustomerActor('ap'));
  createdBookingIds.push(result.booking.id);
  const { intent } = await createOrReuseIntent(pool, ctx, adapter, result.booking.id);
  return intent;
}

describe('afterpay-offered-only-when-eligible', () => {
  test('offered when enabled and within the NZD 1-4000 range', async () => {
    const intent = await makeIntent('ap1', { afterpayEnabled: true, flatCents: 10000 });
    assert.ok(intent.payment_method_types.includes('afterpay_clearpay'));
  });

  test('not offered when disabled in config, even though the amount is eligible', async () => {
    const intent = await makeIntent('ap2', { afterpayEnabled: false, flatCents: 10000 });
    assert.deepEqual(intent.payment_method_types, ['card']);
  });

  test('not offered when enabled but the amount exceeds the NZD maximum (falls back to card)', async () => {
    const intent = await makeIntent('ap3', { afterpayEnabled: true, flatCents: 450000 });
    assert.deepEqual(intent.payment_method_types, ['card']);
  });
});
