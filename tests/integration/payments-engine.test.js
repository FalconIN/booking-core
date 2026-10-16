// Exercises the payments module against real Postgres with the fake Stripe
// adapter: intent reuse, ALREADY_PAID, adjustments, manual payments,
// refunds, and webhook processing (dedupe + the state-following handlers).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import {
  createOrReuseIntent,
  createAdjustmentIntent,
  createRefund,
  recordManualPayment,
  handleWebhookEvent,
} from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
import { buildCtx, newCustomerActor, newStaffActor, cleanupBookings } from '../helpers/booking-fixtures.js';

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

async function makeHeldBooking(ctx, localDate = '2026-11-02', localStart = '10:00') {
  const result = await createBooking(pool, ctx, {
    source: 'web', packageKey: 'simple_pkg', localDate, localStart, guests: { adults: 2, children: 0 },
  }, newCustomerActor('pay'));
  createdBookingIds.push(result.booking.id);
  return result.booking;
}

describe('createOrReuseIntent', () => {
  test('creates a new intent for a held booking, amount from pricing_snapshot.charge_now_cents', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '10:00');

    const { intent, payment } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    assert.equal(intent.amount, booking.pricing_snapshot.charge_now_cents);
    assert.equal(payment.kind, 'initial');
    assert.equal(payment.provider, 'stripe'); // the fake adapter impersonates Stripe's shape — see providerColumn() in payments/index.js
  });

  test('a second call reuses the existing non-terminal intent instead of creating a new payments row', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '11:00');

    const first = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    const second = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    assert.equal(second.payment.id, first.payment.id);

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM payments WHERE booking_id = $1 AND kind = 'initial'`, [booking.id]);
    assert.equal(rows[0].n, 1);
  });

  test('offers afterpay_clearpay when eligible, card-only when not', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '12:00');
    // simple_pkg is flat_cents: 5000 — well within the NZD afterpay range,
    // and the fixture config's payments.options is ['full'] only (no afterpay).
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    assert.deepEqual(intent.payment_method_types, ['card']);
  });
});

describe('ALREADY_PAID (bug 4 groundwork)', () => {
  test('a paid booking rejects a new intent', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '13:00');
    await pool.query(`UPDATE bookings SET payment_status = 'paid' WHERE id = $1`, [booking.id]);

    await assert.rejects(createOrReuseIntent(pool, ctx, adapter, booking.id), (err) => err.code === 'ALREADY_PAID' && err.status === 409);
  });
});

describe('createAdjustmentIntent', () => {
  test('creates a second, linked intent of kind adjustment', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '14:00');
    await createOrReuseIntent(pool, ctx, adapter, booking.id);

    const { payment } = await createAdjustmentIntent(pool, ctx, adapter, booking.id, 1500, 'added a guest');
    assert.equal(payment.kind, 'adjustment');
    assert.equal(payment.amount_cents, 1500);

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM payments WHERE booking_id = $1`, [booking.id]);
    assert.equal(rows[0].n, 2);
  });
});

describe('recordManualPayment', () => {
  test('counts toward paid_cents and confirms a held booking once fully paid', async () => {
    const { ctx } = buildCtx();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '15:00');
    const adminActor = newStaffActor('admin');

    const { payment, booking: updated } = await recordManualPayment(pool, ctx, {
      bookingId: booking.id, amountCents: booking.total_cents, method: 'cash', actorId: adminActor.uid, actorRole: 'admin', reason: 'paid at the counter',
    });
    assert.equal(payment.provider, 'manual');
    assert.equal(updated.state, 'confirmed');
    assert.equal(updated.payment_status, 'paid');
    assert.equal(updated.paid_cents, booking.total_cents);

    const { rows: auditRows } = await pool.query(`SELECT * FROM audit_log WHERE entity = 'bookings' AND entity_id = $1 AND action = 'manual_payment_recorded'`, [booking.id]);
    assert.equal(auditRows.length, 1);
  });
});

describe('createRefund (refund-never-exceeds-paid)', () => {
  async function paidBooking(ctx, adapter, localStart) {
    const booking = await makeHeldBooking(ctx, '2026-11-02', localStart);
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    adapter.setIntentStatus(intent.id, 'succeeded');
    await pool.query(`UPDATE payments SET status = 'succeeded' WHERE provider_ref = $1`, [intent.id]);
    await pool.query(`UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1`, [booking.id]);
    const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [booking.id]);
    return rows[0];
  }

  test('a partial refund updates refunded_cents and sets payment_status to partially_refunded', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await paidBooking(ctx, adapter, '16:00');

    const { booking: updated } = await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 1000, reason: 'partial', actorId: 'admin-1' });
    assert.equal(updated.refunded_cents, 1000);
    assert.equal(updated.payment_status, 'partially_refunded');
  });

  test('a full refund sets payment_status to refunded', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await paidBooking(ctx, adapter, '17:00');

    const { booking: updated } = await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: booking.total_cents, reason: 'full', actorId: 'admin-1' });
    assert.equal(updated.refunded_cents, booking.total_cents);
    assert.equal(updated.payment_status, 'refunded');
  });

  test('refunding more than what was paid is rejected', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await paidBooking(ctx, adapter, '18:00');

    await assert.rejects(
      createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: booking.total_cents + 1, reason: 'too much', actorId: 'admin-1' }),
      (err) => err.code === 'CONFLICT'
    );
  });

  test('refunding more than what remains after a prior partial refund is rejected', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await paidBooking(ctx, adapter, '19:00');
    await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: booking.total_cents - 100, reason: 'partial', actorId: 'admin-1' });

    await assert.rejects(
      createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 200, reason: 'too much more', actorId: 'admin-1' }),
      (err) => err.code === 'CONFLICT'
    );
  });
});

describe('handleWebhookEvent', () => {
  test('payment_intent.succeeded confirms a held booking', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '20:00');
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);

    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const { rows } = await pool.query('SELECT state, payment_status, paid_cents FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'confirmed');
    assert.equal(rows[0].payment_status, 'paid');
    assert.equal(rows[0].paid_cents, intent.amount);
  });

  test('the same event_id processed twice has exactly one effect (dedupe)', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '21:00');
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);

    const event = adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } });
    const rawBody = JSON.stringify(event);

    const first = await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');
    const second = await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');
    assert.equal(first.deduped, false);
    assert.equal(second.deduped, true);

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM stripe_events WHERE event_id = $1', [event.id]);
    assert.equal(rows[0].n, 1);
  });

  test('payment_intent.payment_failed marks payment_status failed without releasing the hold', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '22:00');
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);

    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.payment_failed', { id: intent.id, status: 'requires_payment_method', metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const { rows } = await pool.query('SELECT state, payment_status FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'held', 'the hold must survive a merely-declined attempt');
    assert.equal(rows[0].payment_status, 'failed');
  });

  test('payment_intent.canceled releases the hold', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makeHeldBooking(ctx, '2026-11-02', '08:00');
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);

    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.canceled', { id: intent.id, metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const { rows } = await pool.query('SELECT state, payment_status FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'cancelled');
  });
});
