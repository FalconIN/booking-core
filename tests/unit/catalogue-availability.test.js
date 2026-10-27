import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { validateVenueConfig } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { isSlotOfferable, listSlotsForWeekday } from '../../core/modules/catalogue/availability.js';

function configWith(packageOverrides) {
  return validateVenueConfig({
    venue: { slug: 'test', name: 'Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: 'main', name: 'Main', kind: 'space', capacity: 50, exclusive: false }],
    packages: [
      {
        key: 'pkg',
        name: 'Pkg',
        pricing: { model: 'flat', flat_cents: 1000 },
        guests: { min: 1, max: 20, children_input: 'stepper' },
        duration_min: 90,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'main', units: 'all' }],
        availability: {
          days: ['mon', 'tue'],
          windows: [{ from: '17:00', to: '21:00' }],
          slot_interval_min: 30,
          lead_time_hours: 24,
          max_advance_days: 180,
          ...packageOverrides,
        },
        requires_food_choice: false,
        addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 168, percent: 100 }, { hours_before: 48, percent: 50 }, { hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  });
}

function fixedNow(iso) {
  return createTimeService('Pacific/Auckland', { nowFn: () => DateTime.fromISO(iso, { zone: 'utc' }) });
}

describe('isSlotOfferable: day and window rules', () => {
  test('offers a slot within the window on a configured day', () => {
    const config = configWith({});
    // 2026-01-19 is a Monday. Well ahead of lead time / max advance.
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), true);
  });

  test('rejects a day not in availability.days', () => {
    const config = configWith({});
    const time = fixedNow('2025-12-01T00:00:00Z');
    // 2026-01-21 is a Wednesday.
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-21', localStart: '17:30', time }), false);
  });

  test('rejects a start time outside the window', () => {
    const config = configWith({});
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '16:00', time }), false);
  });

  test('rejects a start time not aligned to slot_interval_min', () => {
    const config = configWith({});
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:15', time }), false);
  });

  test('non-hour duration (90 min) must fit entirely within the window (overlapping-durations-block-correctly groundwork)', () => {
    const config = configWith({});
    const time = fixedNow('2025-12-01T00:00:00Z');
    // window closes 21:00, duration 90min -> last valid start is 19:30 (19:30+90=21:00)
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '19:30', time }), true);
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '20:00', time }), false);
  });

  test('explicit_slots bypasses window/interval math entirely', () => {
    const config = configWith({ windows: undefined, slot_interval_min: undefined, explicit_slots: ['18:00', '19:45'] });
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '18:00', time }), true);
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '18:30', time }), false);
  });

  test('a per-day override changes the slot shape for its days (different slots on Friday/Saturday)', () => {
    const config = configWith({
      overrides: [{ days: ['fri', 'sat'], windows: [{ from: '19:00', to: '23:00' }], slot_interval_min: 60 }],
    });
    const time = fixedNow('2025-12-01T00:00:00Z');
    // 2026-01-23 is a Friday: should use the override window, not the base one.
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-23', localStart: '19:00', time }), true);
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-23', localStart: '17:30', time }), false); // base window time, not override's
  });

  test('rejects an unknown package key', () => {
    const config = configWith({});
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.throws(() => isSlotOfferable({ config, packageKey: 'nope', localDate: '2026-01-19', localStart: '17:30', time }));
  });
});

describe('isSlotOfferable: package availability toggle', () => {
  test('a switched-off package is never offerable, even on an otherwise-valid slot', () => {
    const config = configWith({});
    config.packages[0].available = false;
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), false);
  });

  test('available defaults to true after validation, so the same slot stays offerable', () => {
    const config = configWith({});
    assert.equal(config.packages[0].available, true);
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), true);
  });

  test('min_age does not affect offerability (advisory only, enforced in the venue UI)', () => {
    const config = configWith({});
    config.packages[0].min_age = 15;
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), true);
  });
});

describe('isSlotOfferable: lead time and max advance', () => {
  test('rejects a slot inside the lead_time_hours window', () => {
    const config = configWith({ lead_time_hours: 24 });
    // "now" is 2026-01-19 10:00 local (23:00 UTC prev day) -- less than 24h before 17:30 same day
    const time = fixedNow('2026-01-18T22:00:00Z'); // ~2026-01-19 11:00 NZDT
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), false);
  });

  test('accepts a slot exactly at or beyond lead_time_hours', () => {
    const config = configWith({ lead_time_hours: 24 });
    const time = fixedNow('2026-01-17T22:00:00Z'); // well over 24h before 2026-01-19 17:30 NZDT
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), true);
  });

  test('rejects a slot beyond max_advance_days', () => {
    const config = configWith({ max_advance_days: 10 });
    const time = fixedNow('2025-12-01T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), false);
  });

  test('accepts a slot within max_advance_days', () => {
    const config = configWith({ max_advance_days: 180 });
    const time = fixedNow('2025-12-18T00:00:00Z');
    assert.equal(isSlotOfferable({ config, packageKey: 'pkg', localDate: '2026-01-19', localStart: '17:30', time }), true);
  });
});

describe('listSlotsForWeekday', () => {
  test('enumerates every valid start time for a window + interval', () => {
    const config = configWith({});
    // window 17:00-21:00, duration 90, interval 30 -> starts 17:00..19:30
    assert.deepEqual(listSlotsForWeekday(config, 'pkg', 'mon'), ['17:00', '17:30', '18:00', '18:30', '19:00', '19:30']);
  });

  test('returns an empty list for a weekday with no rule', () => {
    const config = configWith({});
    assert.deepEqual(listSlotsForWeekday(config, 'pkg', 'wed'), []);
  });

  test('returns explicit_slots verbatim when configured', () => {
    const config = configWith({ windows: undefined, slot_interval_min: undefined, explicit_slots: ['18:00', '19:45'] });
    assert.deepEqual(listSlotsForWeekday(config, 'pkg', 'mon'), ['18:00', '19:45']);
  });
});
