// Phase 7 additions over real HTTP: bookings sort + CSV export, today
// overview shape, staff notes, customer correction, phone normalisation,
// the admin UI page contract, and the 'fake' payments provider (migration 0003).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { normalisePhone } from '../../core/modules/customers/index.js';
import { toCsv } from '../../core/modules/admin/csv.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';
import { startAdminApp, tokenFor, authHeaders } from '../helpers/admin-app.js';

let pool;
let migratePool;
let app;
let ctx;
const ids = [];
const suffix = `x${Date.now().toString(36)}`;

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
  const slot = `slot_${suffix}`;
  const config = validateVenueConfig({
    venue: { slug: 'extras', name: 'Extras Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slot, name: 'Slot', kind: 'space', capacity: 10, exclusive: false }],
    packages: [{
      key: 'extras_pkg', name: 'Extras', pricing: { model: 'flat', flat_cents: 5000 }, guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
      buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slot, units: 1 }],
      availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 1000 },
      requires_food_choice: false, addons: [],
    }],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  });
  ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
  app = await startAdminApp({ pool, ctx });
});
after(async () => {
  await app.close();
  await cleanupBookings(migratePool, ids);
  await pool.end();
  await migratePool.end();
});

const staff = () => authHeaders(tokenFor({ role: 'staff' }));
async function mk(localDate, localStart) {
  const r = await createBooking(
    pool, ctx,
    { source: 'admin', packageKey: 'extras_pkg', localDate, localStart, guests: { adults: 2, children: 0 }, customer: { name: 'Zed =cmd', phone: '021 555 0100' } },
    { uid: 'staff-1', role: 'staff' }
  );
  ids.push(r.booking.id);
  return r.booking;
}

describe('bookings table: sort, search, csv', () => {
  test('sorts by a whitelisted column and rejects anything else', async () => {
    const a = await mk('2027-05-01', '10:00');
    const b = await mk('2027-05-02', '10:00');
    const q = 'from_date=2027-05-01&to_date=2027-05-02&sort=local_date';
    const asc = await (await fetch(`${app.baseUrl}/api/v1/admin/bookings?${q}&dir=asc`, { headers: staff() })).json();
    const desc = await (await fetch(`${app.baseUrl}/api/v1/admin/bookings?${q}&dir=desc`, { headers: staff() })).json();
    assert.deepEqual(asc.bookings.map((x) => x.ref), [a.ref, b.ref]);
    assert.deepEqual(desc.bookings.map((x) => x.ref), [b.ref, a.ref]);
    const bad = await fetch(`${app.baseUrl}/api/v1/admin/bookings?sort=${encodeURIComponent('id; DROP TABLE bookings')}`, { headers: staff() });
    assert.equal(bad.status, 400);
  });

  test('csv export returns text/csv with a header row and neutralises formula cells', async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings?from_date=2027-05-01&to_date=2027-05-02&format=csv`, { headers: staff() });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match((await res.text()).split('\r\n')[0], /^ref,state,/);
    assert.equal(toCsv([{ a: '=1+1', b: 'x,y' }], ['a', 'b']), "a,b\r\n'=1+1,\"x,y\"\r\n");
  });
});

describe('today, notes, customers', () => {
  test('today returns slot strip and next-7-days arrays', async () => {
    const d = await (await fetch(`${app.baseUrl}/api/v1/admin/today`, { headers: staff() })).json();
    assert.ok(Array.isArray(d.slots) && Array.isArray(d.upcoming_days) && Array.isArray(d.needs_attention));
  });

  test('staff note appends and is audit-logged with before/after', async () => {
    const b = await mk('2027-05-03', '10:00');
    const res = await fetch(`${app.baseUrl}/api/v1/admin/bookings/${b.id}/note`, { method: 'POST', headers: staff(), body: JSON.stringify({ note: 'allergy: nuts' }) });
    assert.equal(res.status, 200);
    const detail = await (await fetch(`${app.baseUrl}/api/v1/admin/bookings/${b.id}`, { headers: staff() })).json();
    assert.match(detail.booking.notes, /allergy: nuts/);
    assert.ok(detail.audit_timeline.some((e) => e.action === 'booking_note_added'));
  });

  test('customer correction normalises phone, audit-logs, and rejects an invalid number', async () => {
    const b = await mk('2027-05-04', '10:00');
    const url = `${app.baseUrl}/api/v1/admin/customers/${b.customer_id}`;
    const ok = await fetch(url, { method: 'PATCH', headers: staff(), body: JSON.stringify({ phone: '021 555 0199' }) });
    assert.equal((await ok.json()).phone_e164, '+64215550199');
    const bad = await fetch(url, { method: 'PATCH', headers: staff(), body: JSON.stringify({ phone: 'abc' }) });
    assert.equal(bad.status, 400);
    const { rows } = await pool.query("SELECT 1 FROM audit_log WHERE entity = 'customers' AND entity_id = $1 AND action = 'customer_corrected'", [b.customer_id]);
    assert.equal(rows.length, 1);
  });

  test('normalisePhone: NZ default, E.164 passthrough, rejects junk', () => {
    assert.equal(normalisePhone('09 123 4567'), '+6491234567');
    assert.equal(normalisePhone('+61 2 9999 9999'), '+61299999999');
    assert.throws(() => normalisePhone('12'));
  });
});

describe('admin UI + fake provider', () => {
  test('the admin page loads its script as an external module (no inline script, CSP-safe)', () => {
    const page = readFileSync(new URL('../../core/web/admin/index.html', import.meta.url), 'utf8');
    assert.match(page, /<script type="module" src="admin\.js">/);
    assert.doesNotMatch(page, /<script(?![^>]*src=)[^>]*>/);
  });

  test('payments.provider accepts fake and still rejects unknown providers (migration 0003)', async () => {
    const b = await mk('2027-05-05', '10:00');
    const ins = (provider) => migratePool.query("INSERT INTO payments (id, booking_id, kind, provider, amount_cents, status) VALUES (gen_random_uuid(), $1, 'initial', $2, 1, 'succeeded')", [b.id, provider]);
    await ins('fake');
    await assert.rejects(ins('paypal'));
  });
});
