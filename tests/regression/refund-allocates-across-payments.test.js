// Money path (hard rule 4): a refund must come back out of the payments it
// actually went into.
//
// createRefund used to refund against the single most recent succeeded
// payment. That was invisible while a booking had exactly one. Deposits give a
// booking two — a card deposit, then the balance — and if the balance was
// taken at the till the newest payment is the manual row, which takes the
// `provider !== 'manual'` branch as false: no adapter call, no money moving,
// but refunded_cents went up and the books recorded a refund the customer
// never received.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, withTransaction } from '../../core/lib/db.js';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createBooking, confirmBookingForPayment } from '../../core/modules/booking/index.js';
import { createOrReuseIntent, createRefund, recordManualPayment } from '../../core/modules/payments/index.js';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';
import { newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const created = [];
const sfx = `ra${Date.now().toString(36)}`;
const room = `room_${sfx}`;

// $100 booking, 25% deposit: a card leg of $25 and a till leg of $75, which is
// exactly the shape that hid the bug.
const config = validateVenueConfig({
  venue: { slug: 'refundalloc', name: 'Refund Alloc', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: room, name: 'Room', kind: 'space', capacity: 50, exclusive: false }],
  packages: [{
    key: 'group', name: 'Group', pricing: { model: 'per_guest', per_guest_cents: 1000 },
    deposit: { percent: 25, non_refundable: false },
    guests: { min: 1, max: 40, children_input: 'stepper' },
    duration_min: 60, buffer_before_min: 0, buffer_after_min: 0,
    consumes: [{ resource: room, units: 1 }],
    availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 1000 },
    requires_food_choice: false, addons: [],
  }],
  addons: [],
  payments: { options: ['full', 'deposit'], hold_minutes: 15, processing_extension_minutes: 10 },
  policies: { customer_edit_cutoff_hours: 1, max_concurrent_holds_per_customer: 50, refund: [{ hours_before: 0, percent: 100 }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
});

const ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
let day = 1;
const nextDay = () => `2028-07-${String(day++).padStart(2, '0')}`;

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});
after(async () => {
  await cleanupBookings(migratePool, created);
  await pool.end();
  await migratePool.end();
});

// A booking whose deposit went through Stripe and whose balance was taken at
// the till — two succeeded payments, the manual one the more recent.
async function bookPaidTwoWays(adapter) {
  const actor = newCustomerActor(`ra-${randomUUID().slice(0, 6)}`);
  const { booking } = await createBooking(
    pool, ctx,
    { source: 'web', packageKey: 'group', localDate: nextDay(), localStart: '10:00', guests: { adults: 10, children: 0 } },
    actor
  );
  created.push(booking.id);

  const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
  await pool.query(`UPDATE payments SET status = 'succeeded' WHERE provider_ref = $1`, [intent.id]);
  await withTransaction(pool, (client) => confirmBookingForPayment(client, booking.id, { paidCents: 2500 }));
  await recordManualPayment(pool, ctx, { bookingId: booking.id, amountCents: 7500, method: 'eftpos', actorId: 'staff-1' });

  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [booking.id]);
  return { booking: rows[0], actor, intentId: intent.id };
}

describe('a refund is allocated across the payments it came from', () => {
  test('a full refund sends the card leg back through the provider and the till leg nowhere', async () => {
    const adapter = createFakePaymentAdapter();
    const { booking, intentId } = await bookPaidTwoWays(adapter);
    assert.equal(booking.paid_cents, 10000, 'both legs landed');

    const { refunds, booking: after } = await createRefund(pool, ctx, adapter, {
      bookingId: booking.id, amountCents: 10000, reason: 'cancelled', actorId: 'admin-1',
    });

    assert.equal(after.refunded_cents, 10000);
    assert.equal(refunds.length, 2, 'one refund row per payment it came out of');
    assert.equal(refunds.reduce((n, r) => n + r.amount_cents, 0), 10000);

    // The provider is asked for the card leg and nothing more. Before the fix
    // the newest payment was the manual row, so this was zero calls.
    const calls = adapter.calls.filter((c) => c.method === 'createRefund');
    assert.equal(calls.length, 1, 'exactly one provider refund, for the one card payment');
    assert.equal(calls[0].args.amountCents, 2500, 'and only for what the card actually took');
    assert.equal(calls[0].args.paymentIntentId, intentId);
  });

  test('a partial refund smaller than the newest payment stays inside it', async () => {
    const adapter = createFakePaymentAdapter();
    const { booking } = await bookPaidTwoWays(adapter);

    const { refunds } = await createRefund(pool, ctx, adapter, {
      bookingId: booking.id, amountCents: 5000, reason: 'partial', actorId: 'admin-1',
    });

    assert.equal(refunds.length, 1, 'the till leg alone covers it');
    assert.equal(refunds[0].amount_cents, 5000);
    assert.equal(adapter.calls.filter((c) => c.method === 'createRefund').length, 0, 'no card money moves');
  });

  test('refunding more than the payments hold is refused before any provider call', async () => {
    const adapter = createFakePaymentAdapter();
    const { booking } = await bookPaidTwoWays(adapter);

    await assert.rejects(
      () => createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 10001, reason: 'too much', actorId: 'admin-1' }),
      (err) => Boolean(err.message.match(/exceeds/))
    );
    assert.equal(adapter.calls.filter((c) => c.method === 'createRefund').length, 0);
  });

  test('two partial refunds can never together exceed what was paid', async () => {
    const adapter = createFakePaymentAdapter();
    const { booking } = await bookPaidTwoWays(adapter);

    await createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 9000, reason: 'first', actorId: 'admin-1' });
    await assert.rejects(
      () => createRefund(pool, ctx, adapter, { bookingId: booking.id, amountCents: 1001, reason: 'second', actorId: 'admin-1' }),
      (err) => Boolean(err.message.match(/exceeds/))
    );

    const { rows } = await pool.query('SELECT refunded_cents FROM bookings WHERE id = $1', [booking.id]);
    assert.equal(rows[0].refunded_cents, 9000);
  });
});
