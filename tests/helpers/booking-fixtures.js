// Shared fixture builder for booking-engine integration/regression tests.
// Resource keys are suffixed with a random id per call so parallel test
// files never collide on the same (resource_key, time range) in the shared
// booking_test database — there's no schema-per-file isolation here, so
// isolation comes from giving each file's config its own resource keys.
import { randomUUID } from 'node:crypto';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';

const ALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WIDE_WINDOW = [{ from: '00:00', to: '23:30' }];

export function buildTestConfig({ suffix = randomUUID().slice(0, 8), slotACapacity = 1, slotBCapacity = 5 } = {}) {
  const slotA = `slot_a_${suffix}`;
  const slotB = `slot_b_${suffix}`;
  const neonRoom = `neon_room_${suffix}`;

  const raw = {
    venue: { slug: 'booktest', name: 'Book Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [
      { key: slotA, name: 'Slot A', kind: 'space', capacity: slotACapacity, exclusive: false },
      { key: slotB, name: 'Slot B', kind: 'space', capacity: slotBCapacity, exclusive: false },
      { key: neonRoom, name: 'Neon Room', kind: 'room', capacity: 1, exclusive: true },
    ],
    packages: [
      {
        key: 'simple_pkg', name: 'Simple Package', pricing: { model: 'flat', flat_cents: 5000 },
        guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ALL_DAYS, windows: WIDE_WINDOW, slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'ninety_min_pkg', name: 'Ninety Minute Package', pricing: { model: 'flat', flat_cents: 7500 },
        guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 90,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ALL_DAYS, windows: WIDE_WINDOW, slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'capacity_five_pkg', name: 'Capacity Five Package', pricing: { model: 'flat', flat_cents: 3000 },
        guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotB, units: 1 }],
        availability: { days: ALL_DAYS, windows: WIDE_WINDOW, slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'whole_venue_pkg', name: 'Whole Venue Hire', pricing: { model: 'flat', flat_cents: 289900 },
        guests: { min: 1, max: 300, children_input: 'text' }, duration_min: 120,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: '*', units: 'all' }],
        availability: { days: ['sun', 'mon', 'tue'], windows: [{ from: '17:00', to: '21:00' }], slot_interval_min: 30, lead_time_hours: 24, max_advance_days: 180 },
        requires_food_choice: false, addons: [],
      },
      {
        key: 'restricted_pkg', name: 'Restricted Package', pricing: { model: 'flat', flat_cents: 4000 },
        guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '10:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  };

  const config = validateVenueConfig(raw);
  return { config, configHash: computeConfigHash(config), resourceKeys: { slotA, slotB, neonRoom } };
}

export function buildCtx({ nowFn, suffix, slotACapacity, slotBCapacity } = {}) {
  const { config, configHash, resourceKeys } = buildTestConfig({ suffix, slotACapacity, slotBCapacity });
  const time = createTimeService(config.venue.timezone, nowFn ? { nowFn } : {});
  return { ctx: { config, configHash, time }, resourceKeys };
}

export function newCustomerActor(label = 'cust') {
  return { uid: `${label}-${randomUUID()}`, role: 'customer', email: `${label}@example.test` };
}

export function newStaffActor(role = 'admin') {
  return { uid: `${role}-${randomUUID()}`, role };
}

// Best-effort teardown for rows created by these tests. The app role
// (booking_app, used for every engine call above) deliberately has no
// DELETE on bookings/booking_consumption — the real app models cancellation
// via columns, never row deletion — so cleanup needs the migration role's
// connection string instead. Pass a pool built from TEST_MIGRATE_DATABASE_URL.
export async function cleanupBookings(migratePool, bookingIds) {
  if (bookingIds.length === 0) return;
  await migratePool.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE booking_id = ANY($1::uuid[]))', [bookingIds]);
  await migratePool.query('DELETE FROM payments WHERE booking_id = ANY($1::uuid[])', [bookingIds]);
  await migratePool.query('DELETE FROM audit_log WHERE entity = $1 AND entity_id = ANY($2::uuid[])', ['bookings', bookingIds]);
  await migratePool.query('DELETE FROM booking_items WHERE booking_id = ANY($1::uuid[])', [bookingIds]);
  await migratePool.query('DELETE FROM booking_consumption WHERE booking_id = ANY($1::uuid[])', [bookingIds]);
  await migratePool.query('DELETE FROM bookings WHERE id = ANY($1::uuid[])', [bookingIds]);
}
