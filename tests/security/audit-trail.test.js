// BUILD.md section 10 "Audit log": every admin action, every refund, every
// manual payment and every role-sensitive read is recorded with actor, role,
// before/after, IP and request id. Also: audit_log is append-only for the app
// role, and reconciliation is dry-run by default.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { reconcilePayments } from '../../core/modules/payments/reconcile.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';
import { startAdminApp, tokenFor, authHeaders } from '../helpers/admin-app.js';

let pool;
let migratePool;
let app;
let ctx;
const ids = [];
const blockIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
  const slot = `slot_aud_${Date.now().toString(36)}`;
  const config = validateVenueConfig({
    venue: { slug: 'audit', name: 'Audit Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slot, name: 'Room', kind: 'space', capacity: 10, exclusive: false }],
    packages: [{
      key: 'p', name: 'P', pricing: { model: 'flat', flat_cents: 5000 }, guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
      buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slot, units: 1 }],
      availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 1000 },
      requires_food_choice: false, addons: [],
    }],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 100 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  });
  ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
  app = await startAdminApp({ pool, ctx });
});
after(async () => {
  await app.close();
  if (blockIds.length) await migratePool.query('DELETE FROM blocks WHERE id = ANY($1)', [blockIds]);
  await cleanupBookings(migratePool, ids);
  await pool.end();
  await migratePool.end();
});

const adminHeaders = (requestId) => authHeaders(tokenFor({ role: 'admin', uid: `audit-admin-${requestId.slice(0, 8)}` }));
async function paidBooking(date) {
  const r = await createBooking(pool, ctx, { source: 'admin', packageKey: 'p', localDate: date, localStart: '10:00', guests: { adults: 2, children: 0 }, customer: { name: 'Audit Demo' }, noExpiry: true }, { uid: 'seed', role: 'admin' });
  ids.push(r.booking.id);
  const intent = await app.adapter.createIntent({ amountCents: r.booking.total_cents, currency: 'NZD', bookingId: r.booking.id, description: 'fixture', metadata: {}, paymentMethodTypes: ['card'] }, `i:${r.booking.id}`);
  app.adapter.setIntentStatus(intent.id, 'succeeded');
  await pool.query("INSERT INTO payments (id, booking_id, kind, provider, provider_ref, amount_cents, status) VALUES ($1, $2, 'initial', 'fake', $3, $4, 'succeeded')", [randomUUID(), r.booking.id, intent.id, r.booking.total_cents]);
  await pool.query("UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1", [r.booking.id]);
  return r.booking;
}
const auditFor = async (entityId, action) => (await pool.query('SELECT * FROM audit_log WHERE entity_id = $1 AND action = $2', [entityId, action])).rows;

describe('audit rows carry actor, role, before/after, IP and request id', () => {
  test('refund, manual payment, note, block create/delete and customer export are all audited with request context', async () => {
    const booking = await paidBooking('2027-08-02');
    const requestId = randomUUID();
    const headers = { ...adminHeaders(requestId), 'X-Request-Id': requestId };
    const post = (path, body) => fetch(`${app.baseUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

    assert.equal((await post(`/api/v1/admin/bookings/${booking.id}/refund`, { amount_cents: 1000, reason: 'goodwill' })).status, 200);
    const refund = (await auditFor(booking.id, 'refund_issued'))[0];
    assert.ok(refund, 'refund must be audited');
    assert.equal(refund.actor_role, 'admin');
    assert.equal(refund.request_id, requestId);
    assert.ok(refund.ip, 'client ip recorded');
    assert.equal(refund.before.paid_cents, booking.total_cents);
    assert.equal(refund.after.amountCents, 1000);

    assert.equal((await post(`/api/v1/admin/bookings/${booking.id}/manual-payment`, { amount_cents: 500, method: 'cash' })).status, 201);
    assert.equal((await auditFor(booking.id, 'manual_payment_recorded')).length, 1);

    assert.equal((await post(`/api/v1/admin/bookings/${booking.id}/note`, { note: 'hello' })).status, 200);
    assert.equal((await auditFor(booking.id, 'booking_note_added')).length, 1);

    const blockRes = await post('/api/v1/admin/blocks', { resource_key: null, from_utc: '2027-09-01T00:00:00Z', to_utc: '2027-09-01T01:00:00Z', reason: 'maintenance' });
    const { block } = await blockRes.json();
    blockIds.push(block.id);
    assert.equal((await auditFor(block.id, 'block_created')).length, 1);
    const del = await fetch(`${app.baseUrl}/api/v1/admin/blocks/${block.id}`, { method: 'DELETE', headers });
    assert.equal(del.status, 204);
    assert.equal((await auditFor(block.id, 'block_deleted')).length, 1);

    const exp = await fetch(`${app.baseUrl}/api/v1/admin/customers/${booking.customer_id}/export`, { headers });
    assert.equal(exp.status, 200);
    assert.equal((await auditFor(booking.customer_id, 'customer_exported')).length, 1);

    const created = await post('/api/v1/admin/bookings', { package_key: 'p', local_date: '2027-08-03', local_start: '10:00', guests: { adults: 1, children: 0 }, customer: { name: 'Via Admin' } });
    const createdBody = await created.json();
    ids.push(createdBody.booking.id);
    assert.equal((await auditFor(createdBody.booking.id, 'booking_created_by_admin')).length, 1);
  });

  test('the app database role can append to audit_log but cannot update or delete it', async () => {
    await assert.rejects(pool.query("UPDATE audit_log SET action = 'tampered' WHERE false"), /permission denied/);
    await assert.rejects(pool.query('DELETE FROM audit_log WHERE false'), /permission denied/);
  });
});

describe('payment reconciliation', () => {
  test('flags a booking whose paid_cents disagrees with the provider; dry-run changes nothing; --apply corrects and audits', async () => {
    const booking = await paidBooking('2027-08-04');
    await pool.query('UPDATE bookings SET paid_cents = 1234 WHERE id = $1', [booking.id]);
    const dry = await reconcilePayments(pool, app.adapter, { apply: false, bookingIds: [booking.id] });
    const mine = dry.mismatches.find((m) => m.bookingId === booking.id);
    assert.deepEqual([mine.recordedCents, mine.providerCents], [1234, booking.total_cents]);
    assert.equal((await pool.query('SELECT paid_cents FROM bookings WHERE id = $1', [booking.id])).rows[0].paid_cents, 1234, 'dry-run must not change data');

    await reconcilePayments(pool, app.adapter, { apply: true, bookingIds: [booking.id] });
    assert.equal((await pool.query('SELECT paid_cents FROM bookings WHERE id = $1', [booking.id])).rows[0].paid_cents, booking.total_cents);
    assert.equal((await auditFor(booking.id, 'paid_cents_reconciled')).length, 1);
  });
});
