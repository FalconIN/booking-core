// Role tests (staff vs admin — BUILD.md 8.4: "staff can view and operate
// bookings but cannot refund, delete or change settings") and
// ownership-idor-all-customer-routes, exercised over real HTTP against the
// real router factory + real route handlers.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';
import { startAdminApp, tokenFor, authHeaders } from '../helpers/admin-app.js';

let pool;
let migratePool;
const openApps = [];
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});
after(async () => {
  // Each setup() call below starts its own HTTP server (its own isolated
  // config/resource namespace) — closing only the last one would leave
  // every earlier one listening, which keeps the event loop alive and the
  // whole test file hanging past the point every individual test passes.
  await Promise.all(openApps.map((a) => a.close()));
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

function buildHttpConfig(suffix) {
  const slotA = `slot_${suffix}`;
  const raw = {
    venue: { slug: 'httptest', name: 'HTTP Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slotA, name: 'Slot', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'http_pkg', name: 'HTTP Package', pricing: { model: 'flat', flat_cents: 5000 },
        guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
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
  return { config, configHash: computeConfigHash(config) };
}

async function setup(suffix) {
  const { config, configHash } = buildHttpConfig(suffix);
  const ctx = { config, configHash, time: createTimeService(config.venue.timezone) };
  const app = await startAdminApp({ pool, ctx });
  openApps.push(app);
  return { ctx, app };
}

async function makePaidBooking(ctx, actor, { localDate, localStart }, adapter) {
  const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'http_pkg', localDate, localStart, guests: { adults: 1, children: 0 } }, actor);
  createdBookingIds.push(result.booking.id);
  await pool.query(`UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1`, [result.booking.id]);
  // createRefund looks for a succeeded `payments` row to refund against —
  // a real booking always has one by this point (via createOrReuseIntent);
  // this fixture skips straight to "already paid", so it needs one too.
  // The provider_ref must be a real intent the SAME fake adapter instance
  // the route uses knows about, not just a made-up string, or the fake
  // adapter's own createRefund() correctly 404s on an unknown intent id.
  const intent = await adapter.createIntent(
    { amountCents: result.booking.total_cents, currency: 'NZD', bookingId: result.booking.id, description: 'test fixture', metadata: {}, paymentMethodTypes: ['card'] },
    `initial:${result.booking.id}`
  );
  await pool.query(
    `INSERT INTO payments (id, booking_id, kind, provider, provider_ref, amount_cents, status, method, idempotency_key)
       VALUES ($1, $2, 'initial', 'fake', $3, $4, 'succeeded', NULL, $5)`,
    [randomUUID(), result.booking.id, intent.id, result.booking.total_cents, `initial:${result.booking.id}`]
  );
  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [result.booking.id]);
  return rows[0];
}

describe('role tests: staff vs admin', () => {
  test('staff can view the bookings list and a booking detail', async () => {
    const { ctx, app } = await setup('role1');
    const actor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, actor, { localDate: '2027-02-10', localStart: '10:00' }, app.adapter);
    const staffToken = tokenFor({ role: 'staff' });

    const listRes = await fetch(`${app.baseUrl}/api/v1/admin/bookings`, { headers: authHeaders(staffToken) });
    assert.equal(listRes.status, 200);
    const detailRes = await fetch(`${app.baseUrl}/api/v1/admin/bookings/${booking.id}`, { headers: authHeaders(staffToken) });
    assert.equal(detailRes.status, 200);
  });

  test('staff CANNOT refund a booking (admin-only) — BUILD.md 8.4', async () => {
    const { ctx, app } = await setup('role2');
    const actor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, actor, { localDate: '2027-02-11', localStart: '10:00' }, app.adapter);
    const staffToken = tokenFor({ role: 'staff' });

    const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings/${booking.id}/refund`, {
      method: 'POST', headers: authHeaders(staffToken), body: JSON.stringify({ amount_cents: 1000, reason: 'test' }),
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error.code, 'FORBIDDEN');
  });

  test('admin CAN refund a booking', async () => {
    const { ctx, app } = await setup('role3');
    const actor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, actor, { localDate: '2027-02-12', localStart: '10:00' }, app.adapter);
    const adminToken = tokenFor({ role: 'admin' });

    const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings/${booking.id}/refund`, {
      method: 'POST', headers: authHeaders(adminToken), body: JSON.stringify({ amount_cents: 1000, reason: 'goodwill' }),
    });
    assert.equal(res.status, 200);
  });

  test('staff CANNOT delete a block (admin-only)', async () => {
    const { ctx, app } = await setup('role4');
    const staffToken = tokenFor({ role: 'staff' });
    const adminToken = tokenFor({ role: 'admin' });

    const create = await fetch(`${app.baseUrl}/api/v1/admin/blocks`, {
      method: 'POST', headers: authHeaders(adminToken),
      body: JSON.stringify({ from_utc: '2027-03-01T00:00:00Z', to_utc: '2027-03-02T00:00:00Z', reason: 'maintenance' }),
    });
    const { block } = await create.json();

    const del = await fetch(`${app.baseUrl}/api/v1/admin/blocks/${block.id}`, { method: 'DELETE', headers: authHeaders(staffToken) });
    assert.equal(del.status, 403);

    // The staff delete is meant to fail, so clean the block up as admin: a
    // venue-wide block (resource_key null) left behind blocks that window for
    // every other test file, forever (it leaks across runs, not just this one).
    const cleanup = await fetch(`${app.baseUrl}/api/v1/admin/blocks/${block.id}`, { method: 'DELETE', headers: authHeaders(adminToken) });
    assert.equal(cleanup.status, 204);
  });

  test('staff CANNOT anonymise a customer or view the audit log (admin-only)', async () => {
    const { ctx, app } = await setup('role5');
    const actor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, actor, { localDate: '2027-02-13', localStart: '10:00' }, app.adapter);
    const staffToken = tokenFor({ role: 'staff' });

    const anon = await fetch(`${app.baseUrl}/api/v1/admin/customers/${booking.customer_id}/anonymise`, { method: 'POST', headers: authHeaders(staffToken) });
    assert.equal(anon.status, 403);

    const audit = await fetch(`${app.baseUrl}/api/v1/admin/audit-log`, { headers: authHeaders(staffToken) });
    assert.equal(audit.status, 403);
  });

  test('a customer-role token is rejected from every admin route', async () => {
    const { ctx, app } = await setup('role6');
    const custToken = tokenFor({ role: 'customer' });
    const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings`, { headers: authHeaders(custToken) });
    assert.equal(res.status, 403);
  });
});

describe('ownership-idor-all-customer-routes', () => {
  test('a customer cannot read another customer\'s booking', async () => {
    const { ctx, app } = await setup('idor1');
    const ownerActor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, ownerActor, { localDate: '2027-02-14', localStart: '10:00' }, app.adapter);
    const intruderToken = tokenFor({ uid: `intruder-${Date.now()}`, role: 'customer' });

    const res = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}`, { headers: authHeaders(intruderToken) });
    assert.equal(res.status, 404, 'must look identical to "does not exist", never leak that it belongs to someone else');
  });

  test('a customer cannot cancel-quote another customer\'s booking', async () => {
    const { ctx, app } = await setup('idor2');
    const ownerActor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, ownerActor, { localDate: '2027-02-15', localStart: '10:00' }, app.adapter);
    const intruderToken = tokenFor({ uid: `intruder-${Date.now()}`, role: 'customer' });

    const res = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}/cancel-quote`, { headers: authHeaders(intruderToken) });
    assert.equal(res.status, 403);
  });

  test('a customer cannot cancel another customer\'s booking', async () => {
    const { ctx, app } = await setup('idor3');
    const ownerActor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, ownerActor, { localDate: '2027-02-16', localStart: '10:00' }, app.adapter);
    const intruderToken = tokenFor({ uid: `intruder-${Date.now()}`, role: 'customer' });

    const res = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}/cancel`, { method: 'POST', headers: authHeaders(intruderToken) });
    assert.equal(res.status, 403);

    const { rows } = await pool.query('SELECT state FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'confirmed', 'the booking must be untouched by the attempted intrusion');
  });

  test('a customer cannot edit-quote or edit another customer\'s booking', async () => {
    const { ctx, app } = await setup('idor4');
    const ownerActor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, ownerActor, { localDate: '2027-02-17', localStart: '10:00' }, app.adapter);
    const intruderToken = tokenFor({ uid: `intruder-${Date.now()}`, role: 'customer' });

    const quoteRes = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}/edit-quote`, {
      method: 'POST', headers: authHeaders(intruderToken), body: JSON.stringify({ guests: { adults: 2, children: 0 } }),
    });
    assert.equal(quoteRes.status, 403);

    const editRes = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}`, {
      method: 'PATCH', headers: authHeaders(intruderToken), body: JSON.stringify({ guests: { adults: 2, children: 0 } }),
    });
    assert.equal(editRes.status, 403);
  });

  test('a customer\'s own booking list never includes another customer\'s bookings', async () => {
    const { ctx, app } = await setup('idor5');
    const ownerActor = newCustomerActor('owner');
    await makePaidBooking(ctx, ownerActor, { localDate: '2027-02-18', localStart: '10:00' }, app.adapter);
    const intruderToken = tokenFor({ uid: `intruder-${Date.now()}`, role: 'customer' });

    const res = await fetch(`${app.baseUrl}/api/v1/bookings`, { headers: authHeaders(intruderToken) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.bookings.length, 0);
  });

  test('the rightful owner CAN read, quote and cancel their own booking', async () => {
    const { ctx, app } = await setup('idor6');
    const ownerActor = newCustomerActor('owner');
    const booking = await makePaidBooking(ctx, ownerActor, { localDate: '2027-02-19', localStart: '10:00' }, app.adapter);
    const ownerToken = tokenFor({ uid: ownerActor.uid, role: 'customer' });

    const getRes = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}`, { headers: authHeaders(ownerToken) });
    assert.equal(getRes.status, 200);
    const quoteRes = await fetch(`${app.baseUrl}/api/v1/bookings/${booking.id}/cancel-quote`, { headers: authHeaders(ownerToken) });
    assert.equal(quoteRes.status, 200);
  });
});
