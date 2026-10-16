// Bug 4 (part 1): a potential double-charge. Required behaviour: webhook
// dedupe by event id — the same event processed 5 times has exactly one
// effect.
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

describe('no-double-charge-webhook-replay', () => {
  test('the same payment_intent.succeeded event delivered 5 times only ever confirms and pays the booking once', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-06', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('replay'))).booking;
    createdBookingIds.push(booking.id);

    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    const rawBody = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: intent.id, amount: intent.amount, metadata: { booking_id: booking.id } }));

    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(await handleWebhookEvent(pool, ctx, adapter, rawBody, 'fake-sig'));
    }

    assert.equal(results.filter((r) => r.deduped === false).length, 1, 'only the first delivery should actually process');
    assert.equal(results.filter((r) => r.deduped === true).length, 4);

    const { rows } = await pool.query('SELECT state, payment_status, paid_cents FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].state, 'confirmed');
    assert.equal(rows[0].paid_cents, intent.amount, 'paid_cents must reflect the charge exactly once, not 5 times');
  });
});
