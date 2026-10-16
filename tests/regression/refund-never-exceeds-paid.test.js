// "Also required regression tests" (BUILD.md section 9): refund amount can
// never exceed what was paid minus what was already refunded. Checked at
// two layers — payments.createRefund (fails fast, before any Stripe call)
// and booking.applyRefund (defense in depth, inside the same transaction).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { applyRefund } from '../../core/modules/booking/index.js';
import { withTransaction } from '../../core/lib/db.js';
import { createOrReuseIntent, createRefund } from '../../core/modules/payments/index.js';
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

async function makePaidBooking(ctx, adapter, localStart) {
  const booking = (await createBooking(pool, ctx, {
    source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-27', localStart, guests: { adults: 1, children: 0 },
  }, newCustomerActor('refundcap'))).booking;
  createdBookingIds.push(booking.id);
  const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
  await pool.query(`UPDATE payments SET status = 'succeeded' WHERE provider_ref = $1`, [intent.id]);
  await pool.query(`UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1`, [booking.id]);
  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [booking.id]);
  return rows[0];
}

describe('refund-never-exceeds-paid', () => {
  test('payments.createRefund rejects a refund exceeding paid_cents and never calls the adapter', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makePaidBooking(ctx, adapter, '09:00');

    await assert.rejects(
      createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: booking.total_cents + 1, reason: 'over', actorId: 'a1' }),
      (err) => err.code === 'CONFLICT'
    );
    assert.equal(adapter.calls.filter((c) => c.method === 'createRefund').length, 0, 'no refund should ever reach the provider when it would exceed what was paid');
  });

  test('a second refund that would push the running total past paid_cents is rejected', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makePaidBooking(ctx, adapter, '10:00');

    await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: booking.total_cents - 500, reason: 'first', actorId: 'a1' });
    await assert.rejects(
      createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 501, reason: 'second, too much', actorId: 'a1' }),
      (err) => err.code === 'CONFLICT'
    );
  });

  test('booking.applyRefund itself rejects the same over-refund even called directly (defense in depth)', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makePaidBooking(ctx, adapter, '11:00');

    await assert.rejects(
      withTransaction(pool, (client) => applyRefund(client, booking.id, booking.total_cents + 1)),
      (err) => err.code === 'CONFLICT'
    );
  });

  test('a refund for exactly what was paid is allowed', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = await makePaidBooking(ctx, adapter, '12:00');

    const { booking: updated } = await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: booking.total_cents, reason: 'full', actorId: 'a1' });
    assert.equal(updated.refunded_cents, booking.total_cents);
    assert.equal(updated.payment_status, 'refunded');
  });
});
