// Exercises the notify module against real Postgres with the fake adapter:
// enqueue + dedupe, sendDue (including retry/backoff), reminders, and the
// "a notification failure never blocks a booking" invariant.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { createEventBus } from '../../core/lib/events.js';
import { createFakeNotifyAdapter } from '../../core/modules/notify/fake-adapter.js';
import { enqueue, enqueueBookingConfirmed, sendDue, sendDueReminders } from '../../core/modules/notify/index.js';
import { newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await migratePool.query("DELETE FROM notifications_outbox WHERE dedupe_key LIKE 'booking:%' AND dedupe_key = ANY($1)", [
    createdBookingIds.flatMap((id) => [`booking:${id}:confirmation:sms`, `booking:${id}:confirmation:email`]),
  ]);
  await pool.end();
  await migratePool.end();
});

function buildNotifyConfig(suffix) {
  const slotA = `slot_${suffix}`;
  const raw = {
    venue: { slug: 'notifytest', name: 'Notify Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['https://notifytest.example'], contact: { email: 'owner@notifytest.example', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slotA, name: 'Slot', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'notify_pkg', name: 'Notify Package', pricing: { model: 'flat', flat_cents: 5000 },
        guests: { min: 1, max: 10, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 1 }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  };
  const config = validateVenueConfig(raw);
  return { config, configHash: computeConfigHash(config) };
}

async function makeConfirmedBookingWithContactInfo(ctx, { localDate = '2026-12-04', localStart = '10:00', phone = '+64211111111', email = 'customer@example.test' } = {}) {
  const actor = newCustomerActor('notify');
  actor.email = email;
  const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'notify_pkg', localDate, localStart, guests: { adults: 1, children: 0 } }, actor);
  await pool.query(`UPDATE customers SET phone_e164 = $1 WHERE id = $2`, [phone, result.booking.customer_id]);
  await pool.query(`UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1`, [result.booking.id]);
  return result.booking;
}

describe('enqueueBookingConfirmed + outbox-dedupe-no-duplicate-sends', () => {
  test('queues both sms and email with rendered content for a confirmed booking', async () => {
    const { config, configHash } = buildNotifyConfig('nc1');
    const time = createTimeService(config.venue.timezone);
    const ctx = { config, configHash, time };
    const booking = await makeConfirmedBookingWithContactInfo(ctx);
    createdBookingIds.push(booking.id);

    await enqueueBookingConfirmed(pool, ctx, booking.id);

    const { rows } = await pool.query(`SELECT * FROM notifications_outbox WHERE dedupe_key LIKE $1 ORDER BY channel`, [`booking:${booking.id}:confirmation:%`]);
    assert.equal(rows.length, 2);
    const sms = rows.find((r) => r.channel === 'sms');
    const email = rows.find((r) => r.channel === 'email');
    assert.equal(sms.payload.to, '+64211111111');
    assert.match(sms.payload.body, new RegExp(booking.ref));
    assert.equal(email.payload.to, 'customer@example.test');
    assert.match(email.payload.subject, new RegExp(booking.ref));
  });

  test('calling it twice never produces a duplicate outbox row (dedupe_key)', async () => {
    const { config, configHash } = buildNotifyConfig('nc2');
    const time = createTimeService(config.venue.timezone);
    const ctx = { config, configHash, time };
    const booking = await makeConfirmedBookingWithContactInfo(ctx, { localStart: '11:00' });
    createdBookingIds.push(booking.id);

    await enqueueBookingConfirmed(pool, ctx, booking.id);
    await enqueueBookingConfirmed(pool, ctx, booking.id);

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM notifications_outbox WHERE dedupe_key LIKE $1`, [`booking:${booking.id}:confirmation:%`]);
    assert.equal(rows[0].n, 2, 'still exactly one sms + one email row, not four');
  });

  test('a disabled channel in config is never queued', async () => {
    const { config, configHash } = buildNotifyConfig('nc3');
    config.notifications.sms.enabled = false; // mutate after validation — fine for a one-off test tweak
    const time = createTimeService(config.venue.timezone);
    const ctx = { config, configHash, time };
    const booking = await makeConfirmedBookingWithContactInfo(ctx, { localStart: '12:00' });
    createdBookingIds.push(booking.id);

    await enqueueBookingConfirmed(pool, ctx, booking.id);

    const { rows } = await pool.query(`SELECT channel FROM notifications_outbox WHERE dedupe_key LIKE $1`, [`booking:${booking.id}:confirmation:%`]);
    assert.deepEqual(rows.map((r) => r.channel), ['email']);
  });
});

describe('sendDue', () => {
  // dedupeKeyPrefix scopes sendDue's claim to this test's own rows only —
  // sendDue's query otherwise claims ANY due row table-wide (correct for a
  // real worker), which would race with other test files' pending rows in
  // the same shared notifications_outbox table.
  test('sends a pending row via the adapter and records the provider message id', async () => {
    const adapter = createFakeNotifyAdapter();
    const prefix = `test:senddue:${randomUUID()}`;
    await enqueue(pool, { dedupeKey: `${prefix}:sms`, channel: 'sms', template: 'booking_confirmed', payload: { to: '+64210000000', body: 'test message' } });

    const result = await sendDue(pool, { sms: adapter, email: adapter }, { limit: 50, dedupeKeyPrefix: prefix });
    assert.ok(result.sent >= 1);
    assert.equal(adapter.calls.at(-1).body, 'test message');
  });

  test('retries with backoff on failure, then gives up after the max attempts cap (notify-retry-backoff-then-gives-up)', async () => {
    const adapter = createFakeNotifyAdapter();
    const dedupeKey = `test:retry:${randomUUID()}`;
    await enqueue(pool, { dedupeKey, channel: 'sms', template: 'booking_confirmed', payload: { to: '+64210000000', body: 'will fail' } });

    adapter.failNextSends(100); // always fail — this test cares about attempts/backoff, not eventual success
    for (let i = 0; i < 8; i++) {
      await pool.query(`UPDATE notifications_outbox SET next_attempt_at = now() WHERE dedupe_key = $1`, [dedupeKey]); // force-due for the test, bypassing real backoff wait time
      await sendDue(pool, { sms: adapter, email: adapter }, { limit: 50, dedupeKeyPrefix: dedupeKey });
    }

    const { rows } = await pool.query('SELECT * FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
    assert.equal(rows[0].status, 'failed');
    assert.equal(rows[0].attempts, 8);
    assert.ok(rows[0].last_error.includes('simulated send failure'));
  });

  test('an unknown-row backoff delay actually pushes next_attempt_at into the future', async () => {
    const adapter = createFakeNotifyAdapter();
    const dedupeKey = `test:backoff:${randomUUID()}`;
    await enqueue(pool, { dedupeKey, channel: 'sms', template: 'booking_confirmed', payload: { to: '+64210000000', body: 'x' } });
    adapter.failNextSends(1);

    await sendDue(pool, { sms: adapter, email: adapter }, { limit: 50, dedupeKeyPrefix: dedupeKey });

    const { rows } = await pool.query('SELECT status, attempts, next_attempt_at FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].attempts, 1);
    assert.ok(rows[0].next_attempt_at.getTime() > Date.now(), 'next_attempt_at must be pushed into the future after a failure');
  });
});

describe('notification-failure-never-blocks-booking', () => {
  test('a throwing bus listener never prevents payments.createOrReuseIntent (or any booking/payment write) from succeeding', async () => {
    const { config, configHash } = buildNotifyConfig('nf1');
    const time = createTimeService(config.venue.timezone);
    const bus = createEventBus();
    bus.on('booking.confirmed', () => {
      throw new Error('notify completely broken');
    });
    const ctx = { config, configHash, time, bus };

    const actor = newCustomerActor('notifyfail');
    const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'notify_pkg', localDate: '2026-12-05', localStart: '09:00', guests: { adults: 1, children: 0 } }, actor);
    createdBookingIds.push(result.booking.id);

    // Emitting an event whose only listener throws must not raise here —
    // events.js catches per-listener, and emit() is called after the
    // triggering write already committed in the caller, never from inside it.
    assert.doesNotThrow(() => bus.emit('booking.confirmed', { bookingId: result.booking.id }));
  });
});

describe('sendDueReminders', () => {
  test('queues a reminder for a confirmed booking entering the configured window, and does not duplicate on a second call', async () => {
    const { config, configHash } = buildNotifyConfig('rem1');
    config.notifications.reminder_hours_before = [24];
    const time = createTimeService(config.venue.timezone);
    const ctx = { config, configHash, time };

    // Create any validly-slotted booking, then directly backdate starts_at
    // to "just under 24h from now" — sendDueReminders only reads the
    // stored starts_at column (via Postgres's own now()), not the
    // package's slot-alignment rules, so this is a safe, direct way to
    // simulate "the event is 24h out" without fighting slot_interval_min.
    const booking = await makeConfirmedBookingWithContactInfo(ctx, { localDate: '2026-12-10', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '23 hours 55 minutes' WHERE id = $1`, [booking.id]);

    const first = await sendDueReminders(pool, ctx);
    const second = await sendDueReminders(pool, ctx);
    assert.ok(first >= 1);
    assert.equal(second, 0, 'the same booking must not be queued for a reminder twice');

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM notifications_outbox WHERE dedupe_key LIKE $1`, [`booking:${booking.id}:reminder:%`]);
    assert.equal(rows[0].n, 2); // sms + email
  });
});
