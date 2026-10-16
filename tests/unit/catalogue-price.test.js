import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig } from '../../core/lib/config.js';
import { price } from '../../core/modules/catalogue/price.js';
import { computeConfigHash } from '../../core/lib/config.js';

function baseConfig(overrides = {}) {
  return validateVenueConfig({
    venue: { slug: 'test', name: 'Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: 'main', name: 'Main', kind: 'space', capacity: 50, exclusive: false }],
    packages: [
      {
        key: 'flat_pkg',
        name: 'Flat Package',
        pricing: { model: 'flat', flat_cents: 10000 },
        guests: { min: 1, max: 20, children_input: 'stepper' },
        duration_min: 60,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'main', units: 'all' }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 1, max_advance_days: 90 },
        requires_food_choice: false,
        addons: ['pizza', 'nuggets'],
      },
      {
        key: 'per_guest_pkg',
        name: 'Per Guest Package',
        pricing: { model: 'per_guest', per_guest_cents: 500, minimum_total_cents: 2000 },
        guests: { min: 1, max: 20, children_input: 'stepper' },
        duration_min: 60,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'main', units: 'per_guest' }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 1, max_advance_days: 90 },
        requires_food_choice: false,
        addons: [],
      },
      {
        key: 'adult_child_pkg',
        name: 'Adult Child Package',
        pricing: { model: 'per_child_plus_adult', adult_cents: 1000, child_cents: 600 },
        guests: { min: 1, max: 20, children_input: 'stepper' },
        duration_min: 60,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'main', units: 'per_guest' }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 1, max_advance_days: 90 },
        requires_food_choice: false,
        addons: [],
      },
    ],
    addons: [
      {
        key: 'pizza',
        name: 'Pizza',
        unit_price_cents: 2000,
        charge_at: 'checkout',
        selection: 'split_across_variants',
        variants: [
          { key: 'margherita', name: 'Margherita', price_delta_cents: 0, dietary: [] },
          { key: 'hawaiian', name: 'Hawaiian', price_delta_cents: 100, dietary: [] },
        ],
      },
      {
        key: 'nuggets',
        name: 'Chicken nuggets',
        unit_price_cents: 500,
        charge_at: 'arrival',
        selection: 'single',
        variants: [{ key: 'gf', name: 'Gluten-free nuggets', price_delta_cents: 500, dietary: ['gluten_free'] }],
      },
    ],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 168, percent: 100 }, { hours_before: 48, percent: 50 }, { hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
    ...overrides,
  });
}

describe('price(): pricing models', () => {
  test('flat pricing ignores guest count', () => {
    const config = baseConfig();
    const result = price(config, { packageKey: 'flat_pkg', guests: { adults: 2, children: 1 } });
    assert.equal(result.lines[0].line_total_cents, 10000);
    assert.equal(result.total_cents, 10000);
  });

  test('per_guest pricing scales with guests.total', () => {
    const config = baseConfig();
    const result = price(config, { packageKey: 'per_guest_pkg', guests: { adults: 3, children: 2 } });
    // 5 guests * 500c = 2500c, above the 2000c minimum
    assert.equal(result.lines[0].line_total_cents, 2500);
  });

  test('per_guest pricing respects minimum_total_cents', () => {
    const config = baseConfig();
    const result = price(config, { packageKey: 'per_guest_pkg', guests: { adults: 1, children: 0 } });
    // 1 guest * 500c = 500c, below the 2000c minimum -> clamped up
    assert.equal(result.lines[0].line_total_cents, 2000);
  });

  test('per_child_plus_adult charges adults and children separately', () => {
    const config = baseConfig();
    const result = price(config, { packageKey: 'adult_child_pkg', guests: { adults: 2, children: 3 } });
    // 2*1000 + 3*600 = 3800
    assert.equal(result.lines[0].line_total_cents, 3800);
  });

  test('rejects an unknown package key', () => {
    const config = baseConfig();
    assert.throws(() => price(config, { packageKey: 'nope', guests: { adults: 1, children: 0 } }));
  });

  test('rejects guest counts outside package limits', () => {
    const config = baseConfig();
    assert.throws(() => price(config, { packageKey: 'flat_pkg', guests: { adults: 0, children: 0 } }));
    assert.throws(() => price(config, { packageKey: 'flat_pkg', guests: { adults: 30, children: 0 } }));
  });
});

describe('price(): add-ons', () => {
  test('variant price deltas are added to the addon unit price', () => {
    const config = baseConfig();
    const result = price(config, {
      packageKey: 'flat_pkg',
      guests: { adults: 2, children: 0 },
      addons: [{ addonKey: 'pizza', variants: [{ variantKey: 'hawaiian', quantity: 1 }] }],
    });
    const pizzaLine = result.lines.find((l) => l.key === 'pizza');
    assert.equal(pizzaLine.unit_price_cents, 2100); // 2000 + 100 delta
    assert.equal(pizzaLine.line_total_cents, 2100);
  });

  test('split_across_variants: quantities must sum exactly to selectionQuantity', () => {
    const config = baseConfig();
    assert.throws(
      () =>
        price(config, {
          packageKey: 'flat_pkg',
          guests: { adults: 2, children: 0 },
          addons: [
            {
              addonKey: 'pizza',
              selectionQuantity: 5,
              variants: [
                { variantKey: 'margherita', quantity: 2 },
                { variantKey: 'hawaiian', quantity: 2 },
              ],
            },
          ],
        }),
      /sum exactly to 5/
    );
  });

  test('split_across_variants: a correct split produces one line per variant', () => {
    const config = baseConfig();
    const result = price(config, {
      packageKey: 'flat_pkg',
      guests: { adults: 2, children: 0 },
      addons: [
        {
          addonKey: 'pizza',
          selectionQuantity: 5,
          variants: [
            { variantKey: 'margherita', quantity: 2 },
            { variantKey: 'hawaiian', quantity: 3 },
          ],
        },
      ],
    });
    const pizzaLines = result.lines.filter((l) => l.key === 'pizza');
    assert.equal(pizzaLines.length, 2);
    // 2*2000 + 3*2100 = 4000 + 6300 = 10300
    assert.equal(pizzaLines[0].line_total_cents + pizzaLines[1].line_total_cents, 10300);
  });

  test('single-selection addon rejects more than one variant line', () => {
    const config = baseConfig();
    assert.throws(() =>
      price(config, {
        packageKey: 'flat_pkg',
        guests: { adults: 2, children: 0 },
        addons: [{ addonKey: 'nuggets', variants: [{ variantKey: 'gf', quantity: 1 }, { variantKey: 'gf', quantity: 1 }] }],
      })
    );
  });

  test('rejects an addon not offered by the chosen package', () => {
    const config = baseConfig();
    assert.throws(() =>
      price(config, {
        packageKey: 'per_guest_pkg', // has no addons
        guests: { adults: 1, children: 0 },
        addons: [{ addonKey: 'pizza', variants: [{ variantKey: 'margherita', quantity: 1 }] }],
      })
    );
  });
});

describe('price(): checkout vs arrival (extra-food-charged-at-checkout / arrival-lines-not-charged-online)', () => {
  test('checkout-charged addon is included in charge_now_cents', () => {
    const config = baseConfig();
    const result = price(config, {
      packageKey: 'flat_pkg',
      guests: { adults: 2, children: 0 },
      addons: [{ addonKey: 'pizza', variants: [{ variantKey: 'margherita', quantity: 1 }] }],
    });
    // flat 10000 + pizza 2000 = 12000, all charged now
    assert.equal(result.charge_now_cents, 12000);
    assert.equal(result.collect_on_arrival_cents, 0);
  });

  test('arrival-charged addon is excluded from charge_now_cents and shown separately', () => {
    const config = baseConfig();
    const result = price(config, {
      packageKey: 'flat_pkg',
      guests: { adults: 2, children: 0 },
      addons: [{ addonKey: 'nuggets', variants: [{ variantKey: 'gf', quantity: 2 }] }],
    });
    assert.equal(result.charge_now_cents, 10000); // package only
    assert.equal(result.collect_on_arrival_cents, 2000); // 2 * (500+500)
    assert.equal(result.total_cents, 12000);
  });
});

describe('price(): GST', () => {
  test('GST-inclusive: total_cents equals subtotal, tax is the embedded component', () => {
    const config = baseConfig({ tax: { gst_registered: true, rate: 0.15, prices_include_tax: true, number: '123-456-789' } });
    const result = price(config, { packageKey: 'flat_pkg', guests: { adults: 2, children: 0 } });
    assert.equal(result.total_cents, 10000);
    assert.equal(result.charge_now_cents, 10000);
    // 10000 inclusive at 15% -> gst = 10000 - 10000/1.15 = 1304.35 -> rounds to 1304
    assert.equal(result.tax_cents, 1304);
  });

  test('GST-exclusive: tax is added on top of the subtotal', () => {
    const config = baseConfig({ tax: { gst_registered: true, rate: 0.15, prices_include_tax: false, number: '123-456-789' } });
    const result = price(config, { packageKey: 'flat_pkg', guests: { adults: 2, children: 0 } });
    assert.equal(result.tax_cents, 1500); // 10000 * 0.15
    assert.equal(result.total_cents, 11500);
    assert.equal(result.charge_now_cents, 11500);
  });

  test('not GST-registered: no tax lines at all', () => {
    const config = baseConfig(); // gst_registered: false
    const result = price(config, { packageKey: 'flat_pkg', guests: { adults: 2, children: 0 } });
    assert.equal(result.tax_cents, 0);
  });

  test('GST is computed only once, over the checkout subtotal, not per line', () => {
    const config = baseConfig({ tax: { gst_registered: true, rate: 0.15, prices_include_tax: true, number: '123' } });
    const result = price(config, {
      packageKey: 'flat_pkg',
      guests: { adults: 2, children: 0 },
      addons: [{ addonKey: 'pizza', variants: [{ variantKey: 'margherita', quantity: 1 }] }],
    });
    // checkout subtotal = 10000 + 2000 = 12000 inclusive @15% -> 12000 - 12000/1.15 = 1565.2... -> 1565
    assert.equal(result.tax_cents, 1565);
  });
});

describe('price(): pricing-snapshot-immune-to-config-change groundwork', () => {
  test('price() is a pure function of (config, selection) — same inputs, same output, every time', () => {
    const config = baseConfig();
    const selection = { packageKey: 'flat_pkg', guests: { adults: 2, children: 1 } };
    const a = price(config, selection);
    const b = price(config, selection);
    assert.deepEqual(a, b);
  });

  test('a config_hash computed before a price change does not match the hash after it', () => {
    const before = baseConfig();
    const after = baseConfig({
      packages: before.packages.map((p) => (p.key === 'flat_pkg' ? { ...p, pricing: { model: 'flat', flat_cents: 99999 } } : p)),
    });
    const hashBefore = computeConfigHash(before);
    const hashAfter = computeConfigHash(after);
    const priceBefore = price(before, { packageKey: 'flat_pkg', guests: { adults: 1, children: 0 } });
    const priceAfter = price(after, { packageKey: 'flat_pkg', guests: { adults: 1, children: 0 } });

    assert.notEqual(hashBefore, hashAfter);
    assert.notEqual(priceBefore.total_cents, priceAfter.total_cents);
    // The point of storing { pricing_snapshot, config_hash } on a booking (BUILD.md
    // hard rule 7) is exactly this: a price computed under `before` stays `before`'s
    // price forever, as a plain value, regardless of what `after` later says.
    assert.equal(priceBefore.total_cents, 10000);
  });
});
