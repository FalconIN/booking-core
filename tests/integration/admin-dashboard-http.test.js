// The dashboard's own two endpoints, over real HTTP.
//
// /admin/config is what makes one shared admin fit every venue: the UI reads
// its branding, packages, capacity and whether food features apply from here
// rather than from anything hardcoded. /admin/calendar is the single call the
// calendar view makes for a date range.
//
// Both are checked against TWO different venue shapes in the same file, which
// is the point: a venue with food and whole-room packages, and one with ticket
// tiers, a per-guest resource and no food at all.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { DateTime } from 'luxon';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';
import { startAdminApp, tokenFor, authHeaders } from '../helpers/admin-app.js';

const sfx = `d${Date.now().toString(36)}`;
const room = `room_${sfx}`;
const course = `course_${sfx}`;
let pool;
let migratePool;
const ids = [];

// Venue A: whole-room packages, a split-across-variants food add-on.
const foodVenue = validateVenueConfig({
  venue: { slug: 'fooda', name: 'Food Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: room, name: 'Room', kind: 'room', capacity: 1, exclusive: false }],
  packages: [{
    key: 'party', name: 'Party', pricing: { model: 'flat', flat_cents: 20000 },
    guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 120,
    buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: room, units: 'all' }],
    availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 1000 },
    requires_food_choice: true, addons: ['pizza'],
  }],
  addons: [{ key: 'pizza', name: 'Pizza', unit_price_cents: 1500, charge_at: 'checkout', selection: 'split_across_variants', variants: [{ key: 'cheese', name: 'Cheese', price_delta_cents: 0, dietary: ['vegetarian'] }] }],
  payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
  policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 5, refund: [{ hours_before: 0, percent: 100 }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
});

// Venue B: ticket tiers, a per-guest resource, branding, and no food anywhere.
const ticketVenue = validateVenueConfig({
  venue: { slug: 'ticketb', name: 'Ticket Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: course, name: 'Course', kind: 'space', capacity: 36, exclusive: false }],
  packages: [{
    key: 'round', name: 'A Round',
    pricing: { model: 'ticket_tiers', tiers: [{ key: 'adult', name: 'Adult', price_cents: 2000, counts_as: 'adult' }, { key: 'kid', name: 'Kid', price_cents: 1000, counts_as: 'child' }] },
    guests: { min: 1, max: 15, children_input: 'stepper' }, duration_min: 60,
    buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: course, units: 'per_guest' }],
    availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '10:00', to: '18:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 1000 },
    requires_food_choice: false, addons: ['table'],
  }, {
    // A whole-venue hire: it consumes everything, so while it runs nobody else
    // can be on the course whatever its own headcount.
    key: 'whole_venue', name: 'Whole Venue',
    pricing: { model: 'flat', flat_cents: 50000 },
    guests: { min: 10, max: 100, children_input: 'stepper' }, duration_min: 120,
    buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: '*', units: 'all' }],
    availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '10:00', to: '18:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 1000 },
    requires_food_choice: false, addons: [],
    price_placeholder: true,
  }],
  addons: [{ key: 'table', name: 'Reserved table', unit_price_cents: 500, charge_at: 'checkout', selection: 'single', variants: [{ key: 'std', name: 'Standard', price_delta_cents: 0, dietary: [] }] }],
  payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
  policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 5, refund: [{ hours_before: 0, percent: 100 }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
  branding: { accent_color: '#8dc63f' },
});

const ctxFor = (config) => ({ config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) });
const staff = tokenFor({ role: 'staff' });
const get = (app, path) => fetch(`${app.baseUrl}${path}`, { headers: authHeaders(staff) });

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});
after(async () => {
  await cleanupBookings(migratePool, ids);
  await pool.end();
  await migratePool.end();
});

describe('GET /admin/me says who is signed in', () => {
  test('it answers from the verified token claims', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      const token = tokenFor({ uid: 'uid-123', email: 'desk@example.invalid', role: 'staff' });
      const d = await (await fetch(`${app.baseUrl}/api/v1/admin/me`, { headers: authHeaders(token) })).json();
      assert.deepEqual(d, { uid: 'uid-123', role: 'staff', email: 'desk@example.invalid', name: null });
    } finally { await app.close(); }
  });

  test('the role it reports is the token\'s, never one the caller asks for', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      const token = tokenFor({ uid: 'uid-staff', email: 'desk@example.invalid', role: 'staff' });
      const res = await fetch(`${app.baseUrl}/api/v1/admin/me?role=admin`, { headers: authHeaders(token) });
      const d = await res.json();
      assert.equal(d.role, 'staff', 'a query param must not be able to promote anyone (hard rule 6)');
    } finally { await app.close(); }
  });

  test('it needs staff auth', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      assert.equal((await fetch(`${app.baseUrl}/api/v1/admin/me`)).status, 401);
      const customer = tokenFor({ uid: 'uid-cust', role: 'customer' });
      assert.equal((await fetch(`${app.baseUrl}/api/v1/admin/me`, { headers: authHeaders(customer) })).status, 403);
    } finally { await app.close(); }
  });
});

describe('GET /admin/config describes the venue to its own dashboard', () => {
  test('a venue with food add-ons says so, and reports no guest capacity for whole-room packages', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(foodVenue) });
    try {
      const res = await get(app, '/api/v1/admin/config');
      assert.equal(res.status, 200);
      const d = await res.json();
      assert.equal(d.venue.name, 'Food Venue');
      assert.equal(d.has_food_addons, true, 'a required food choice and a dietary variant both say food');
      assert.equal(d.guest_capacity, null, 'nothing is consumed per guest, so there is no guest denominator');
      assert.equal(d.branding, null);
      assert.deepEqual(d.packages.map((p) => p.key), ['party']);
      assert.equal(d.packages[0].pricing_model, 'flat');
      assert.equal(d.day_window.from_min, 9 * 60, 'the axis starts when the venue opens');
      assert.equal(d.day_window.to_min, 17 * 60);
    } finally { await app.close(); }
  });

  test('a venue with no food says so, and reports its per-guest capacity and branding', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      const d = await (await get(app, '/api/v1/admin/config')).json();
      assert.equal(d.has_food_addons, false, 'a single-select add-on with no dietary tags is not food');
      assert.equal(d.guest_capacity, 36, 'the per-guest resource is the denominator');
      assert.equal(d.branding.accent_color, '#8dc63f');
      assert.equal(d.packages[0].pricing_model, 'ticket_tiers');
      assert.equal(d.packages[0].takes_deposit, false);
      // The resource(s) each package occupies, and the venue's resource list,
      // so a multi-resource venue's dashboard can label a booking by location.
      assert.deepEqual(d.resources, [{ key: course, name: 'Course', capacity: 36 }]);
      assert.deepEqual(d.packages[0].resource_keys, [course]);
      assert.equal(d.day_window.from_min, 10 * 60);
      assert.equal(d.day_window.to_min, 18 * 60);
      // The filter lists must match the bookings table's own CHECK constraints,
      // or the UI offers a filter that can never match a row.
      assert.deepEqual(d.states, ['held', 'confirmed', 'completed', 'expired', 'cancelled', 'no_show']);
      assert.deepEqual(d.payment_statuses, ['unpaid', 'processing', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'failed']);
    } finally { await app.close(); }
  });

  test('it needs staff auth like every other admin route', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      assert.equal((await fetch(`${app.baseUrl}/api/v1/admin/config`)).status, 401);
    } finally { await app.close(); }
  });
});

describe('GET /admin/calendar returns a date range in one call', () => {
  test('bookings inside the range come back with the customer and what is owing; those outside do not', async () => {
    const ctx = ctxFor(ticketVenue);
    const app = await startAdminApp({ pool, ctx });
    try {
      const mk = async (localDate) => {
        const { booking } = await createBooking(pool, ctx, {
          source: 'admin', packageKey: 'round', localDate, localStart: '10:00',
          tickets: [{ tierKey: 'adult', quantity: 2 }], noExpiry: true,
          customer: { name: 'Calendar Tester', email: `cal-${sfx}-${localDate}@example.invalid`, phone: '021 555 0123' },
        }, { uid: 'test-admin', role: 'admin' });
        ids.push(booking.id);
        return booking;
      };
      const inside = await mk('2029-04-10');
      await mk('2029-05-20'); // well outside the window below

      const d = await (await get(app, '/api/v1/admin/calendar?from_date=2029-04-08&to_date=2029-04-14')).json();
      const refs = d.bookings.map((b) => b.ref);
      assert.ok(refs.includes(inside.ref), 'the booking in range is returned');
      assert.equal(d.bookings.length, 1, 'and only that one');

      const row = d.bookings[0];
      assert.equal(row.customer_name, 'Calendar Tester', 'the calendar shows who it is for');
      assert.equal(row.guests_total, 2);
      assert.equal(row.duration_min, 60, 'the block needs a length to draw');
      assert.equal(row.balance_owing_cents, row.total_cents, 'nothing paid yet, so all of it is owing');
      assert.equal(row.deposit_cents, null, 'this package takes no deposit');
      assert.ok(!('pricing_snapshot' in row), 'the whole snapshot is not shipped to the calendar');
    } finally { await app.close(); }
  });

  test('a block overlapping the range comes back with plain instants, not a range literal', async () => {
    const ctx = ctxFor(ticketVenue);
    const app = await startAdminApp({ pool, ctx });
    try {
      const made = await fetch(`${app.baseUrl}/api/v1/admin/blocks`, {
        method: 'POST',
        headers: authHeaders(tokenFor({ role: 'admin' })),
        body: JSON.stringify({ resource_key: null, from_utc: '2029-04-11T01:00:00Z', to_utc: '2029-04-11T04:00:00Z', reason: 'Maintenance' }),
      });
      assert.equal(made.status, 201);
      const { block } = await made.json();
      try {
        const d = await (await get(app, '/api/v1/admin/calendar?from_date=2029-04-08&to_date=2029-04-14')).json();
        const found = d.blocks.find((b) => b.id === block.id);
        assert.ok(found, 'the block is in the range');
        assert.equal(new Date(found.from_utc).toISOString(), '2029-04-11T01:00:00.000Z');
        assert.equal(new Date(found.to_utc).toISOString(), '2029-04-11T04:00:00.000Z');
        assert.equal(found.reason, 'Maintenance');
      } finally {
        await fetch(`${app.baseUrl}/api/v1/admin/blocks/${block.id}`, { method: 'DELETE', headers: authHeaders(tokenFor({ role: 'admin' })) });
      }
    } finally { await app.close(); }
  });

  test('the range is required and validated', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      assert.equal((await get(app, '/api/v1/admin/calendar')).status, 400);
      assert.equal((await get(app, '/api/v1/admin/calendar?from_date=nope&to_date=2029-04-14')).status, 400);
    } finally { await app.close(); }
  });
});

describe('the overview reports peak occupancy, not a daily total', () => {
  // The whole point: a venue that takes 40 people across a day is not full,
  // and an exclusive hire of 12 people IS full. The old figure added up every
  // guest of the day and compared that to how many fit at once.
  // A fixed clock, so "today" is a known future day and a 10:00 slot is still
  // ahead of "now". With the real clock the test would pass in the morning and
  // fail every afternoon.
  // Each test gets its own day, or the exclusive hire in one would hold the
  // course against the rounds in the next.
  const frozen = (config, day) => ({
    config,
    configHash: computeConfigHash(config),
    time: createTimeService(config.venue.timezone, { nowFn: () => DateTime.fromISO(`${day}T08:00:00`, { zone: config.venue.timezone }).toUTC() }),
  });

  const makeToday = async (ctx, packageKey, extra) => {
    const today = ctx.time.utcToLocal(ctx.time.now()).localDate;
    const { booking } = await createBooking(pool, ctx, {
      source: 'admin', packageKey, localDate: today, localStart: '10:00', noExpiry: true,
      customer: { name: 'Peak Tester', email: `peak-${sfx}-${packageKey}@example.invalid`, phone: '021 555 0124' },
      ...extra,
    }, { uid: 'test-admin', role: 'admin' });
    ids.push(booking.id);
    return booking;
  };

  test('an exclusive booking holds the whole venue, however few people are on it', async () => {
    const ctx = frozen(ticketVenue, '2029-06-20');
    const app = await startAdminApp({ pool, ctx });
    try {
      await makeToday(ctx, 'whole_venue', { guests: { adults: 12, children: 0 } });
      const d = await (await get(app, '/api/v1/admin/today')).json();
      assert.equal(d.peak.exclusive, true, 'the venue is given over to one booking');
      assert.equal(d.peak.guests, 36, 'so the peak is the whole capacity, not the 12 who turned up');
      assert.equal(d.peak.at, '10:00');
      assert.equal(d.guests_expected, 12, 'the headcount itself is still the headcount');
    } finally { await app.close(); }
  });

  test('ordinary bookings count the people actually overlapping', async () => {
    const ctx = frozen(ticketVenue, '2029-06-21');
    const app = await startAdminApp({ pool, ctx });
    try {
      // Two rounds an hour apart; `round` runs 60 minutes, so they do NOT overlap.
      await makeToday(ctx, 'round', { tickets: [{ tierKey: 'adult', quantity: 4 }] });
      const today = ctx.time.utcToLocal(ctx.time.now()).localDate;
      const { booking: later } = await createBooking(pool, ctx, {
        source: 'admin', packageKey: 'round', localDate: today, localStart: '11:00', noExpiry: true,
        tickets: [{ tierKey: 'adult', quantity: 3 }],
        customer: { name: 'Peak Tester', email: `peak2-${sfx}@example.invalid`, phone: '021 555 0125' },
      }, { uid: 'test-admin', role: 'admin' });
      ids.push(later.id);

      const d = await (await get(app, '/api/v1/admin/today')).json();
      assert.equal(d.guests_expected, 7, 'seven people come in over the day');
      assert.equal(d.peak.guests, 4, 'but only four are ever on the course at once');
      assert.equal(d.peak.exclusive, false);
    } finally { await app.close(); }
  });
});

describe('an admin can take a ticket-priced booking at the desk', () => {
  test('tickets and bundles are accepted, and the headcount is derived from them', async () => {
    const ctx = ctxFor(ticketVenue);
    const app = await startAdminApp({ pool, ctx });
    try {
      // Exactly the body the new-booking form sends: no `guests` at all.
      const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings`, {
        method: 'POST',
        headers: authHeaders(tokenFor({ role: 'admin' })),
        body: JSON.stringify({
          package_key: 'round', local_date: '2029-06-12', local_start: '10:00', no_expiry: true,
          tickets: [{ tier_key: 'adult', quantity: 2 }, { tier_key: 'kid', quantity: 1 }],
          customer: { name: 'Desk Walkin', email: `desk-${sfx}@example.invalid`, phone: '021 555 0126' },
        }),
      });
      assert.equal(res.status, 201, 'the form could not book this package at all before');
      const { booking } = await res.json();
      ids.push(booking.id);
      assert.equal(booking.guests_total, 3, 'derived from the tickets, not sent by the client');
      assert.equal(booking.total_cents, 2 * 2000 + 1000);
    } finally { await app.close(); }
  });

  test('a booking sent with only guest counts is refused for a ticket-priced package', async () => {
    const ctx = ctxFor(ticketVenue);
    const app = await startAdminApp({ pool, ctx });
    try {
      const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings`, {
        method: 'POST',
        headers: authHeaders(tokenFor({ role: 'admin' })),
        body: JSON.stringify({
          package_key: 'round', local_date: '2029-06-13', local_start: '10:00',
          guests: { adults: 2, children: 0 },
          customer: { name: 'Desk Walkin', email: `desk2-${sfx}@example.invalid`, phone: '021 555 0127' },
        }),
      });
      assert.equal(res.status, 400, 'which is why the form must send tickets');
      const d = await res.json();
      assert.match(d.error.message, /ticket/i);
    } finally { await app.close(); }
  });
});

describe('the bookings table filters by date in the v1 wire format', () => {
  test('from_date/to_date are accepted (they are snake_case like every other query param)', async () => {
    const app = await startAdminApp({ pool, ctx: ctxFor(ticketVenue) });
    try {
      const res = await get(app, '/api/v1/admin/bookings?from_date=2029-04-08&to_date=2029-04-14');
      assert.equal(res.status, 200, 'a camelCase-only schema here would 400 the dashboard');
      const d = await res.json();
      assert.ok(Array.isArray(d.bookings));
      assert.ok(d.bookings.every((b) => b.local_date >= '2029-04-08' && b.local_date <= '2029-04-14'));
    } finally { await app.close(); }
  });
});
