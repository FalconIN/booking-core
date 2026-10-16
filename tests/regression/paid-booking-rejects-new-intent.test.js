// Bug 4 (part 3): a booking that is already paid must reject any attempt
// to create a new intent, rather than silently charging again.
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

describe('paid-booking-rejects-new-intent', () => {
  test('once a booking is confirmed and paid via webhook, a second createOrReuseIntent call is rejected', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-08', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('paidreject'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } }));
    await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig');

    await assert.rejects(createOrReuseIntent(pool, ctx, adapter, booking.id), (err) => err.code === 'ALREADY_PAID' && err.status === 409);

    const createIntentCalls = adapter.calls.filter((c) => c.method === 'createIntent');
    assert.equal(createIntentCalls.length, 1, 'no second intent should ever have been created');
  });
});
