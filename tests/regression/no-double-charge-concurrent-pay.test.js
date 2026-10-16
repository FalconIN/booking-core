// Bug 4 (part 2): 10 parallel "pay" calls for the same booking must result
// in exactly one intent/payments row — never two intents racing to charge
// the same booking twice.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { createBooking } from '../../core/modules/booking/index.js';
import { createOrReuseIntent } from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
import { buildCtx, newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL, max: 20 });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

describe('no-double-charge-concurrent-pay', () => {
  test('10 concurrent createOrReuseIntent calls for the same booking produce exactly one intent', async () => {
    const { ctx } = buildCtx();
    const adapter = createFakePaymentAdapter();
    const booking = (await createBooking(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-07', localStart: '09:00', guests: { adults: 1, children: 0 },
    }, newCustomerActor('concpay'))).booking;
    createdBookingIds.push(booking.id);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => createOrReuseIntent(pool, ctx, adapter, booking.id))
    );

    const distinctIntentIds = new Set(results.map((r) => r.intent.id));
    assert.equal(distinctIntentIds.size, 1, `expected exactly one intent, got ${distinctIntentIds.size}`);

    const createIntentCalls = adapter.calls.filter((c) => c.method === 'createIntent');
    assert.equal(createIntentCalls.length, 1, 'the adapter should only ever be asked to create one intent');

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM payments WHERE booking_id = $1 AND kind = 'initial'`, [booking.id]);
    assert.equal(rows[0].n, 1);
  });
});
