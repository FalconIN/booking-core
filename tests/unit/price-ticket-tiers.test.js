// The `ticket_tiers` pricing model (core feature 8.1): named tiers priced
// independently, plus fixed-price bundles whose composition the customer picks.
// Guest counts are DERIVED from the tickets, never supplied by the client.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { price } from '../../core/modules/catalogue/price.js';
import { validateVenueConfig } from '../../core/lib/config.js';

// A deliberately generic venue: no real venue's numbers, so this test says
// nothing about any particular business (hard rule 1).
const baseConfig = (overrides = {}) => ({
  venue: { slug: 'tiertest', name: 'Tier Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: 'course', name: 'Course', kind: 'space', capacity: 40, exclusive: false }],
  packages: [
    {
      key: 'round',
      name: 'Round',
      pricing: {
        model: 'ticket_tiers',
        tiers: [
          { key: 'adult', name: 'Adult', price_cents: 2000, counts_as: 'adult' },
          { key: 'concession', name: 'Concession', price_cents: 1500, counts_as: 'adult' },
          { key: 'child', name: 'Child', price_cents: 1000, counts_as: 'child' },
        ],
        bundles: [{ key: 'family', name: 'Family', price_cents: 5000, compositions: [{ adult: 2, child: 2 }, { adult: 1, child: 3 }] }],
      },
      guests: { min: 1, max: 15, children_input: 'stepper' },
      duration_min: 90,
      buffer_before_min: 0,
      buffer_after_min: 0,
      consumes: [{ resource: 'course', units: 'per_guest' }],
      availability: { days: ['mon'], windows: [{ from: '10:00', to: '18:00' }], slot_interval_min: 15, lead_time_hours: 0, max_advance_days: 365 },
      requires_food_choice: false,
      addons: [],
    },
  ],
  addons: [],
  payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
  policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 5, refund: [{ hours_before: 48, percent: 100 }, { hours_before: 0, percent: 0 }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
  ...overrides,
});

const config = validateVenueConfig(baseConfig());

describe('ticket_tiers: tiers price independently', () => {
  test('each tier is charged at its own price and the guest split is derived', () => {
    const q = price(config, { packageKey: 'round', tickets: [{ tierKey: 'adult', quantity: 2 }, { tierKey: 'child', quantity: 3 }] });
    assert.equal(q.total_cents, 2 * 2000 + 3 * 1000);
    // Derived, not supplied: 2 adults, 3 children.
    assert.deepEqual(q.guests, { adults: 2, children: 3, total: 5 });
    assert.equal(q.charge_now_cents, q.total_cents);
  });

  test('a third tier (concession) counts as an adult but costs less', () => {
    const q = price(config, { packageKey: 'round', tickets: [{ tierKey: 'concession', quantity: 4 }] });
    assert.equal(q.total_cents, 4 * 1500);
    assert.deepEqual(q.guests, { adults: 4, children: 0, total: 4 });
  });

  test('one line per tier, all charged at checkout, none itemised as an addon', () => {
    const q = price(config, { packageKey: 'round', tickets: [{ tierKey: 'adult', quantity: 1 }, { tierKey: 'child', quantity: 1 }] });
    assert.equal(q.lines.length, 2);
    for (const line of q.lines) {
      assert.equal(line.kind, 'ticket');
      assert.equal(line.charge_at, 'checkout');
      assert.notEqual(line.kind, 'addon', 'ticket lines must never create booking_items rows');
    }
    assert.deepEqual(q.lines.map((l) => l.key), ['adult', 'child']);
  });

  test('a client-supplied guests block is ignored, so it can never contradict the tickets', () => {
    const q = price(config, { packageKey: 'round', guests: { adults: 99, children: 99 }, tickets: [{ tierKey: 'adult', quantity: 1 }] });
    assert.deepEqual(q.guests, { adults: 1, children: 0, total: 1 });
  });
});

describe('ticket_tiers: bundles', () => {
  test('a bundle is one fixed price, cheaper than its parts, and expands to its guests', () => {
    const q = price(config, { packageKey: 'round', bundles: [{ bundleKey: 'family', compositionIndex: 0, quantity: 1 }] });
    assert.equal(q.total_cents, 5000);
    assert.ok(5000 < 2 * 2000 + 2 * 1000, 'the bundle must be cheaper than buying the tiers separately');
    assert.deepEqual(q.guests, { adults: 2, children: 2, total: 4 });
  });

  test('the second composition of the same bundle costs the same but counts differently', () => {
    const q = price(config, { packageKey: 'round', bundles: [{ bundleKey: 'family', compositionIndex: 1, quantity: 1 }] });
    assert.equal(q.total_cents, 5000);
    assert.deepEqual(q.guests, { adults: 1, children: 3, total: 4 });
  });

  test('the chosen composition is recorded on the line, by index and as a label', () => {
    const q = price(config, { packageKey: 'round', bundles: [{ bundleKey: 'family', compositionIndex: 1, quantity: 1 }] });
    const line = q.lines[0];
    assert.equal(line.composition_index, 1);
    assert.equal(line.variantKey, '1 adult + 3 child');
  });

  test('bundles and loose tickets combine, and quantity multiplies', () => {
    const q = price(config, {
      packageKey: 'round',
      tickets: [{ tierKey: 'adult', quantity: 1 }],
      bundles: [{ bundleKey: 'family', compositionIndex: 0, quantity: 2 }],
    });
    assert.equal(q.total_cents, 2000 + 2 * 5000);
    assert.deepEqual(q.guests, { adults: 1 + 4, children: 4, total: 9 });
  });

  test('composition defaults to the first when the client does not say', () => {
    const q = price(config, { packageKey: 'round', bundles: [{ bundleKey: 'family', quantity: 1 }] });
    assert.deepEqual(q.guests, { adults: 2, children: 2, total: 4 });
  });
});

describe('ticket_tiers: rejections', () => {
  const rejects = (selection, re) => assert.throws(() => price(config, { packageKey: 'round', ...selection }), re);

  test('no tickets at all is refused', () => rejects({}, /choose at least one ticket/i));
  test('an unknown tier is refused', () => rejects({ tickets: [{ tierKey: 'nope', quantity: 1 }] }, /unknown ticket tier/i));
  test('an unknown bundle is refused', () => rejects({ bundles: [{ bundleKey: 'nope', quantity: 1 }] }, /unknown ticket bundle/i));
  test('a composition that does not exist is refused', () => rejects({ bundles: [{ bundleKey: 'family', compositionIndex: 7, quantity: 1 }] }, /no composition 7/i));
  test('a zero or fractional quantity is refused', () => {
    rejects({ tickets: [{ tierKey: 'adult', quantity: 0 }] }, /positive integer/i);
    rejects({ tickets: [{ tierKey: 'adult', quantity: 1.5 }] }, /positive integer/i);
  });
  test('derived guests over the package maximum are refused', () => {
    rejects({ tickets: [{ tierKey: 'adult', quantity: 16 }] }, /outside package limits/i);
  });
});

describe('ticket_tiers: tax and add-ons behave exactly as for other models', () => {
  test('GST-inclusive extracts the component once over the checkout subtotal', () => {
    const gstConfig = validateVenueConfig(baseConfig({ tax: { gst_registered: true, rate: 0.15, prices_include_tax: true, number: '123-456-789' } }));
    const q = price(gstConfig, { packageKey: 'round', tickets: [{ tierKey: 'adult', quantity: 2 }] });
    assert.equal(q.total_cents, 4000, 'an inclusive price is unchanged by tax');
    assert.ok(q.tax_cents > 0 && q.tax_cents < 4000);
    assert.equal(q.charge_now_cents, 4000);
  });

  test('GST-exclusive adds the component on top', () => {
    const exConfig = validateVenueConfig(baseConfig({ tax: { gst_registered: true, rate: 0.15, prices_include_tax: false, number: '123-456-789' } }));
    const q = price(exConfig, { packageKey: 'round', tickets: [{ tierKey: 'adult', quantity: 2 }] });
    assert.equal(q.charge_now_cents, 4000 + q.tax_cents);
  });
});

describe('the other pricing models are untouched by this feature', () => {
  // The point of this block: adding ticket_tiers must not change a single cent
  // for any venue that does not use it.
  const withPricing = (pricing, guests) => {
    const cfg = baseConfig();
    cfg.packages[0].pricing = pricing;
    cfg.packages[0].guests = { min: 1, max: 20, children_input: 'stepper' };
    return price(validateVenueConfig(cfg), { packageKey: 'round', guests });
  };

  test('flat still prices flat, with one package line', () => {
    const q = withPricing({ model: 'flat', flat_cents: 28900 }, { adults: 9, children: 3 });
    assert.equal(q.total_cents, 28900);
    assert.equal(q.lines.length, 1);
    assert.equal(q.lines[0].kind, 'package');
    assert.deepEqual(q.guests, { adults: 9, children: 3, total: 12 });
  });

  test('per_guest still multiplies by the head count', () => {
    const q = withPricing({ model: 'per_guest', per_guest_cents: 1234 }, { adults: 3, children: 2 });
    assert.equal(q.total_cents, 1234 * 5);
    assert.equal(q.lines[0].kind, 'package');
  });

  test('per_child_plus_adult still splits adults from children', () => {
    const q = withPricing({ model: 'per_child_plus_adult', adult_cents: 3000, child_cents: 1000 }, { adults: 2, children: 4 });
    assert.equal(q.total_cents, 2 * 3000 + 4 * 1000);
    assert.equal(q.lines[0].kind, 'package');
  });

  test('minimum_total_cents still floors the other models', () => {
    const q = withPricing({ model: 'per_guest', per_guest_cents: 100, minimum_total_cents: 5000 }, { adults: 1, children: 0 });
    assert.equal(q.total_cents, 5000);
  });

  test('a non-ticket package still refuses a missing guests block', () => {
    const cfg = baseConfig();
    cfg.packages[0].pricing = { model: 'per_guest', per_guest_cents: 100 };
    assert.throws(() => price(validateVenueConfig(cfg), { packageKey: 'round' }), /guests\.adults/i);
  });
});

describe('config validation of the new model', () => {
  const badPricing = (pricing) => {
    const cfg = baseConfig();
    cfg.packages[0].pricing = pricing;
    return () => validateVenueConfig(cfg);
  };

  test('a bundle referencing an unknown tier is rejected at boot, not at sell time', () => {
    assert.throws(
      badPricing({
        model: 'ticket_tiers',
        tiers: [{ key: 'adult', name: 'Adult', price_cents: 100, counts_as: 'adult' }],
        bundles: [{ key: 'family', name: 'Family', price_cents: 100, compositions: [{ ghost: 2 }] }],
      }),
      /references unknown tier/i
    );
  });

  test('duplicate tier keys are rejected', () => {
    assert.throws(
      badPricing({
        model: 'ticket_tiers',
        tiers: [
          { key: 'adult', name: 'Adult', price_cents: 100, counts_as: 'adult' },
          { key: 'adult', name: 'Adult again', price_cents: 200, counts_as: 'adult' },
        ],
      }),
      /duplicate ticket tier key/i
    );
  });

  test('a bundle key colliding with a tier key is rejected', () => {
    assert.throws(
      badPricing({
        model: 'ticket_tiers',
        tiers: [{ key: 'adult', name: 'Adult', price_cents: 100, counts_as: 'adult' }],
        bundles: [{ key: 'adult', name: 'Clash', price_cents: 100, compositions: [{ adult: 2 }] }],
      }),
      /collides with a tier key/i
    );
  });

  test('counts_as must be adult or child', () => {
    assert.throws(badPricing({ model: 'ticket_tiers', tiers: [{ key: 'x', name: 'X', price_cents: 100, counts_as: 'teen' }] }));
  });
});
