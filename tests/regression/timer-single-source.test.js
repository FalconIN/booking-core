// Bug 7: hold timer and payment timer showed different countdowns. Contract:
// every endpoint that returns a hold returns the IDENTICAL expires_at (one
// canonical UTC string) plus server_now. The countdown module's skew
// handling is covered in tests/unit/countdown.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';
import { startAdminApp, tokenFor, authHeaders } from '../helpers/admin-app.js';

const pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
const migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
const ids = [];
let app;
after(async () => {
  await app?.close();
  await cleanupBookings(migratePool, ids);
  await pool.end();
  await migratePool.end();
});

test('timer-single-source: create, resume, GET and pay all return the identical expires_at', async () => {
  const slot = `slot_t7${Date.now().toString(36)}`;
  const config = validateVenueConfig({
    venue: { slug: 'timer', name: 'Timer Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slot, name: 'Slot', kind: 'space', capacity: 10, exclusive: false }],
    packages: [{
      key: 'p', name: 'P', pricing: { model: 'flat', flat_cents: 5000 }, guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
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
  const ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
  app = await startAdminApp({ pool, ctx });
  const headers = authHeaders(tokenFor({ role: 'customer', email: `t7-${Date.now()}@example.com` }));
  const body = (key) => JSON.stringify({ package_key: 'p', local_date: '2027-06-01', local_start: '10:00', guests: { adults: 2, children: 0 }, customer: { name: 'Timer Test', phone: '021 555 0111' }, idempotency_key: key });

  const created = await (await fetch(`${app.baseUrl}/api/v1/bookings`, { method: 'POST', headers, body: body(`k1-${Date.now()}`) })).json();
  ids.push(created.booking.id);
  const resumed = await (await fetch(`${app.baseUrl}/api/v1/bookings`, { method: 'POST', headers, body: body(`k2-${Date.now()}`) })).json();
  const fetched = await (await fetch(`${app.baseUrl}/api/v1/bookings/${created.booking.id}`, { headers })).json();
  const paid = await (await fetch(`${app.baseUrl}/api/v1/bookings/${created.booking.id}/pay`, { method: 'POST', headers })).json();

  assert.equal(resumed.resumed, true);
  const all = [created.expires_at, resumed.expires_at, fetched.expires_at, paid.expires_at];
  assert.ok(all.every((v) => v === all[0]), `expires_at differs across endpoints: ${all.join(' | ')}`);
  assert.match(all[0], /Z$/, 'canonical UTC form');
  for (const r of [created, resumed, fetched, paid]) assert.ok(r.server_now);
});
