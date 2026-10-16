// BUILD.md 8.5: "A notification failure never blocks or rolls back a
// booking." Proves this structurally: payments.handleIntentSucceeded
// confirms the booking and commits BEFORE emit() ever runs, and emit()
// itself (core/lib/events.js) never propagates a listener's exception back
// to the caller.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { createOrReuseIntent, handleWebhookEvent } from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
import { createEventBus } from '../../core/lib/events.js';
import { buildCtx, newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

describe('notification-failure-never-blocks-booking', () => {
  test('a payment_intent.succeeded webhook still confirms the booking even when every notify listener throws', async () => {
    const { ctx: baseCtx } = buildCtx();
    const bus = createEventBus();
    let listenerRan = false;
    bus.on('booking.confirmed', () => {
      listenerRan = true;
      throw new Error('notify is completely broken right now');
    });
    const ctx = { ...baseCtx, bus };
    const adapter = createFakePaymentAdapter();

    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-12-11', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('notifyblock'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } }));

    // Must not throw, even though the notify listener explodes.
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    assert.equal(listenerRan, true, 'the broken listener must actually have run, to prove this isn\'t passing by accident');
    const { rows } = await pool.query('SELECT state, payment_status FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'confirmed');
    assert.equal(rows[0].payment_status, 'paid');
  });
});
