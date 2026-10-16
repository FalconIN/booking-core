// Pure tests for resolveConsumption/bufferedRange — no database (capacity.js's
// assertCapacityAvailable itself is covered by integration/regression tests
// since it queries real Postgres).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { validateVenueConfig } from '../../core/lib/config.js';
import { resolveConsumption, bufferedRange } from '../../core/modules/booking/capacity.js';
import { createTimeService } from '../../core/lib/time.js';

function baseConfig() {
  return validateVenueConfig({
    venue: { slug: 'test', name: 'Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [
      { key: 'main_floor', name: 'Main floor', kind: 'space', capacity: 50, exclusive: false },
      { key: 'neon_room', name: 'Neon Room', kind: 'room', capacity: 1, exclusive: true },
    ],
    packages: [
      {
        key: 'per_guest_pkg', name: 'Per Guest', pricing: { model: 'per_guest', per_guest_cents: 100 },
        guests: { min: 1, max: 50, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 10, buffer_after_min: 15,
        consumes: [{ resource: 'main_floor', units: 'per_guest' }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 1, max_advance_days: 90 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'whole_venue', name: 'Whole Venue', pricing: { model: 'flat', flat_cents: 10000 },
        guests: { min: 1, max: 300, children_input: 'text' }, duration_min: 120,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: '*', units: 'all' }],
        availability: { days: ['sun'], windows: [{ from: '17:00', to: '21:00' }], slot_interval_min: 30, lead_time_hours: 24, max_advance_days: 180 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'fixed_room', name: 'Neon Room Hire', pricing: { model: 'flat', flat_cents: 5000 },
        guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 30,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: 'neon_room', units: 1 }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 30, lead_time_hours: 1, max_advance_days: 90 },
        requires_food_choice: false, addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  });
}

describe('resolveConsumption', () => {
  test('per_guest units scale with guest count on the named resource', () => {
    const config = baseConfig();
    const pkg = config.packages.find((p) => p.key === 'per_guest_pkg');
    const reqs = resolveConsumption(config, pkg, 12);
    assert.deepEqual(reqs, [{ resourceKey: 'main_floor', units: 12, capacity: 50, exclusive: false }]);
  });

  test('"*" resource expands to every resource, "all" units become exclusive regardless of the resource\'s own exclusive flag', () => {
    const config = baseConfig();
    const pkg = config.packages.find((p) => p.key === 'whole_venue');
    const reqs = resolveConsumption(config, pkg, 200);
    assert.equal(reqs.length, 2);
    assert.ok(reqs.every((r) => r.exclusive === true));
    const mainFloor = reqs.find((r) => r.resourceKey === 'main_floor');
    assert.equal(mainFloor.units, 50); // "all" -> resource.capacity
  });

  test('a fixed numeric units requirement on an already-exclusive resource stays exclusive', () => {
    const config = baseConfig();
    const pkg = config.packages.find((p) => p.key === 'fixed_room');
    const reqs = resolveConsumption(config, pkg, 4);
    assert.deepEqual(reqs, [{ resourceKey: 'neon_room', units: 1, capacity: 1, exclusive: true }]);
  });
});

describe('bufferedRange', () => {
  test('widens [startsAt, endsAt) by buffer_before_min/buffer_after_min', () => {
    const time = createTimeService('Pacific/Auckland');
    const startsAt = time.localToUTC('2026-05-04', '10:00');
    const endsAt = time.addMinutes(startsAt, 60);
    const range = bufferedRange(startsAt, endsAt, 10, 15, time);
    assert.equal(range.from.toISO(), DateTime.fromISO('2026-05-04T09:50:00', { zone: 'Pacific/Auckland' }).toUTC().toISO());
    assert.equal(range.to.toISO(), DateTime.fromISO('2026-05-04T11:15:00', { zone: 'Pacific/Auckland' }).toUTC().toISO());
  });
});
