import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig } from '../../core/lib/config.js';
import { getPublicConfig } from '../../core/modules/catalogue/index.js';

// Minimal valid config with two packages: one plain, one switched off with an
// age limit — the shape the witching-hour site needs to render a greyed-out,
// 15+ deal.
function configWith(pkgOverrides = {}) {
  const base = {
    key: 'classic',
    name: 'Classic Round',
    pricing: { model: 'flat', flat_cents: 1800 },
    guests: { min: 1, max: 20, children_input: 'stepper' },
    duration_min: 60,
    buffer_before_min: 0,
    buffer_after_min: 0,
    consumes: [{ resource: 'main', units: 'per_guest' }],
    availability: { days: ['tue'], windows: [{ from: '11:00', to: '20:00' }], slot_interval_min: 15, lead_time_hours: 0, max_advance_days: 180 },
    requires_food_choice: false,
    addons: [],
  };
  return validateVenueConfig({
    venue: { slug: 'test', name: 'Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: 'main', name: 'Main', kind: 'space', capacity: 40, exclusive: false }],
    packages: [base, { ...base, key: 'xxx', name: 'XXX Round', ...pkgOverrides }],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 48, percent: 100 }, { hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: true }, reminder_hours_before: [24], templates: 'TODO' },
  });
}

describe('getPublicConfig: available + min_age exposure', () => {
  test('every package carries `available` (defaulted true) so a site can render state', () => {
    const pub = getPublicConfig(configWith());
    assert.ok(pub.packages.every((p) => p.available === true));
  });

  test('a switched-off, age-limited package is still served, flagged', () => {
    const pub = getPublicConfig(configWith({ available: false, min_age: 15 }));
    const xxx = pub.packages.find((p) => p.key === 'xxx');
    assert.ok(xxx, 'an unavailable package is still present in public config, not dropped');
    assert.equal(xxx.available, false);
    assert.equal(xxx.min_age, 15);
  });

  test('min_age is omitted when a package has no age limit', () => {
    const pub = getPublicConfig(configWith());
    assert.equal(pub.packages.find((p) => p.key === 'classic').min_age, undefined);
  });

  test('still strips internal capacity mechanics (resources/consumes)', () => {
    const pub = getPublicConfig(configWith());
    assert.equal(pub.resources, undefined);
    assert.ok(pub.packages.every((p) => p.consumes === undefined));
  });
});
