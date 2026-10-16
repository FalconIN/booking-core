// Bug 19: a payment arrived after the hold had expired. Required
// behaviour: re-check capacity in a transaction. If still free, confirm.
// If not, refund in full automatically and alert admin — never leave a
// customer charged without a booking.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { createOrReuseIntent, handleWebhookEvent } from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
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

async function backdateHold(bookingId) {
  await pool.query(`UPDATE bookings SET hold_expires_at = now() - interval '1 hour' WHERE id = $1`, [bookingId]);
}

describe('late-payment-confirms-or-refunds', () => {
  test('confirms the booking if the slot is still free when the late payment arrives', async () => {
    const { ctx } = buildCtx({ slotACapacity: 1 });
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-20', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('late1'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    await backdateHold(booking.id);

    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const { rows } = await pool.query('SELECT state, payment_status, paid_cents FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'confirmed');
    assert.equal(rows[0].payment_status, 'paid');
    assert.equal(rows[0].paid_cents, intent.amount);

    const { rows: refundRows } = await pool.query(`SELECT count(*)::int AS n FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE booking_id = $1)`, [booking.id]);
    assert.equal(refundRows[0].n, 0, 'no refund should have happened — the customer got their booking');
  });

  test('refunds in full automatically if someone else took the slot before the late payment arrived', async () => {
    const { ctx } = buildCtx({ slotACapacity: 1 });
    const adapter = createFakePaymentAdapter();

    const bookingA = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-21', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('late2a'))).booking;
    createdBookingIds.push(bookingA.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, bookingA.id);
    await backdateHold(bookingA.id);

    // A second customer takes the now-expired slot (lazy expiry kicks in
    // inside this very call) before A's late payment is processed.
    const bookingB = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-21', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('late2b'))).booking;
    createdBookingIds.push(bookingB.id);

    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: bookingA.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const { rows } = await pool.query('SELECT state FROM bookings WHERE id = $1', [bookingA.id]);
    assert.equal(rows[0].state, 'expired', 'A never gets to keep a confirmed booking for a slot it no longer holds');

    const { rows: refundRows } = await pool.query(
      `SELECT r.amount_cents FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.booking_id = $1`,
      [bookingA.id]
    );
    assert.equal(refundRows.length, 1);
    assert.equal(refundRows[0].amount_cents, intent.amount, 'A must be refunded in full, never left charged without a booking');
  });
});
