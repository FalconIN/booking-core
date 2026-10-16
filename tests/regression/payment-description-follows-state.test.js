// Bug 5: the intent description got stuck saying "Pending" after the
// payment actually succeeded. Required behaviour: description/metadata are
// regenerated from booking state at creation, confirmation, and cancel/refund
// — never left stale.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { createOrReuseIntent, createRefund, handleWebhookEvent } from '../../core/modules/payments/index.js';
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

describe('payment-description-follows-state', () => {
  test('description says "held" at creation, then "confirmed" after payment succeeds — never left stale', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-13', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('descstate'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    assert.match(intent.description, /, held$/);

    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const refreshed = await adapter.retrieveIntent(intent.id);
    assert.match(refreshed.description, /, confirmed$/);
    assert.doesNotMatch(refreshed.description, /held|[Pp]ending/);
  });

  test('description reflects "cancelled" after the payment is canceled', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-13', localStart: '10:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('descstate'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.canceled', { id: intent.id, metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    const refreshed = await adapter.retrieveIntent(intent.id);
    assert.match(refreshed.description, /, cancelled$/);
  });

  test('description is refreshed (and still correctly says "confirmed") after a confirmed booking is partially refunded', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-13', localStart: '11:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('descstate'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    adapter.setIntentStatus(intent.id, 'succeeded');
    await pool.query(`UPDATE payments SET status = 'succeeded' WHERE provider_ref = $1`, [intent.id]);
    await pool.query(`UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1`, [booking.id]);

    const beforeRefresh = adapter.calls.filter((c) => c.method === 'updateIntent').length;
    await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 1000, reason: 'test', actorId: 'admin-1' });
    const afterRefresh = adapter.calls.filter((c) => c.method === 'updateIntent').length;

    assert.ok(afterRefresh > beforeRefresh, 'the refund must trigger a description/metadata refresh on the intent');
    const refreshed = await adapter.retrieveIntent(intent.id);
    assert.match(refreshed.description, /, confirmed$/, 'the booking itself is still "confirmed" after a partial refund — the description must say so, not something stale');
  });
});
