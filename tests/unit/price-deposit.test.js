// Deposits (core feature 8.3): a part-payment taken online with the balance
// owing later. A deposit changes ONLY `charge_now_cents`; the booking's lines,
// tax and total are untouched, so one booking, one snapshot and one refund path
// still cover it.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { price } from '../../core/modules/catalogue/price.js';
import { validateVenueConfig } from '../../core/lib/config.js';

const venue = (pkgPatch = {}, cfgPatch = {}) =>
  validateVenueConfig({
    venue: { slug: 'deptest', name: 'Deposit Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: 'room', name: 'Room', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'party',
        name: 'Party',
        pricing: { model: 'per_guest', per_guest_cents: 1000 },
        guests: { min: 1, max: 40, children_input: 'stepper' },
        duration_min: 60,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'room', units: 1 }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false,
        addons: [],
        ...pkgPatch,
      },
    ],
    addons: [],
    // The option is only enabled when a package actually takes a deposit:
    // core refuses an enabled-but-unused "deposit" option.
    payments: { options: pkgPatch.deposit ? ['full', 'deposit'] : ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 5, refund: [{ hours_before: 48, percent: 100 }, { hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    ...cfgPatch,
  });

const quote = (cfg, guests = { adults: 10, children: 0 }) => price(cfg, { packageKey: 'party', guests });

describe('a deposit changes only what is charged now', () => {
  test('a percentage deposit charges that share and records the balance', () => {
    const q = quote(venue({ deposit: { percent: 25 } }));
    assert.equal(q.total_cents, 10000, 'the booking is still worth the full amount');
    assert.equal(q.charge_now_cents, 2500);
    assert.equal(q.balance_owing_cents, 7500);
    assert.equal(q.deposit_cents, 2500);
  });

  test('a fixed deposit charges exactly that', () => {
    const q = quote(venue({ deposit: { fixed_cents: 3000 } }));
    assert.equal(q.charge_now_cents, 3000);
    assert.equal(q.balance_owing_cents, 7000);
  });

  test('min_cents floors a percentage deposit', () => {
    const q = quote(venue({ deposit: { percent: 10, min_cents: 5000 } }));
    assert.equal(q.charge_now_cents, 5000, '10% would be 1000, the floor wins');
    assert.equal(q.balance_owing_cents, 5000);
  });

  test('a deposit never exceeds the booking value', () => {
    const q = quote(venue({ deposit: { fixed_cents: 999999 } }));
    assert.equal(q.charge_now_cents, q.total_cents);
    assert.equal(q.balance_owing_cents, 0);
  });

  test('the lines and the tax are identical with and without a deposit', () => {
    const without = quote(venue());
    const with_ = quote(venue({ deposit: { percent: 25 } }));
    assert.deepEqual(with_.lines, without.lines);
    assert.equal(with_.tax_cents, without.tax_cents);
    assert.equal(with_.total_cents, without.total_cents);
    assert.equal(with_.subtotal_cents, without.subtotal_cents);
  });

  test('GST is computed over the whole booking, not over the deposit', () => {
    const gst = { gst_registered: true, rate: 0.15, prices_include_tax: true, number: '123' };
    const full = price(venue({}, { tax: gst }), { packageKey: 'party', guests: { adults: 10, children: 0 } });
    const dep = price(venue({ deposit: { percent: 25 } }, { tax: gst }), { packageKey: 'party', guests: { adults: 10, children: 0 } });
    assert.equal(dep.tax_cents, full.tax_cents, 'tax follows the booking, not the payment schedule');
    assert.ok(dep.tax_cents > 0);
  });
});

describe('a package without a deposit is completely unaffected', () => {
  test('charge_now is the full checkout amount and deposit fields stay null', () => {
    const q = quote(venue());
    assert.equal(q.charge_now_cents, 10000);
    assert.equal(q.balance_owing_cents, 0);
    assert.equal(q.deposit_cents, null);
    assert.equal(q.deposit_non_refundable, null);
  });
});

describe('config refuses a deposit that cannot work', () => {
  const bad = (pkgPatch, cfgPatch) => () => venue(pkgPatch, cfgPatch);

  test('a deposit needs exactly one of percent or fixed_cents', () => {
    assert.throws(bad({ deposit: { percent: 25, fixed_cents: 1000 } }), /exactly one of/i);
    assert.throws(bad({ deposit: { min_cents: 100 } }), /exactly one of/i);
  });

  test('min_cents is meaningless on a fixed deposit', () => {
    assert.throws(bad({ deposit: { fixed_cents: 1000, min_cents: 500 } }), /only applies to a percentage/i);
  });

  test('a package deposit requires the venue to enable deposits', () => {
    assert.throws(
      bad({ deposit: { percent: 25 } }, { payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 } }),
      /payments\.options must include/i
    );
  });

  test('a percentage over 100 is refused', () => {
    assert.throws(bad({ deposit: { percent: 150 } }));
  });
});
