// Money path (hard rule 4): a non-refundable deposit is withheld from the
// cancellation refund, and a refund can still never exceed what was paid.
// Also proves the deposit is what actually gets charged online.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../core/lib/db.js';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createBooking, applyManualPayment, confirmBookingForPayment, quoteCancel, cancelBooking, quoteEdit } from '../../core/modules/booking/index.js';
import { withTransaction } from '../../core/lib/db.js';
import { newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const created = [];
const sfx = Date.now().toString(36);
const room = `room_dep_${sfx}`;

// Two packages, identical but for the deposit, so every assertion below is a
// straight comparison rather than a claim about one of them in isolation.
const config = validateVenueConfig({
  venue: { slug: 'deposittest', name: 'Deposit Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
  tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
  resources: [{ key: room, name: 'Room', kind: 'space', capacity: 50, exclusive: false }],
  packages: [
    {
      key: 'with_deposit',
      name: 'With deposit',
      pricing: { model: 'per_guest', per_guest_cents: 1000 },
      deposit: { percent: 25, non_refundable: true },
      guests: { min: 1, max: 40, children_input: 'stepper' },
      duration_min: 60, buffer_before_min: 0, buffer_after_min: 0,
      consumes: [{ resource: room, units: 1 }],
      availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 1000 },
      requires_food_choice: false, addons: [],
    },
    {
      key: 'full_payment',
      name: 'Full payment',
      pricing: { model: 'per_guest', per_guest_cents: 1000 },
      guests: { min: 1, max: 40, children_input: 'stepper' },
      duration_min: 60, buffer_before_min: 0, buffer_after_min: 0,
      consumes: [{ resource: room, units: 1 }],
      availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 1000 },
      requires_food_choice: false, addons: [],
    },
  ],
  addons: [],
  payments: { options: ['full', 'deposit'], hold_minutes: 15, processing_extension_minutes: 10 },
  // 100% back if you cancel in time, so anything withheld is the deposit rule
  // and nothing else.
  policies: { customer_edit_cutoff_hours: 1, max_concurrent_holds_per_customer: 50, refund: [{ hours_before: 1, percent: 100 }, { hours_before: 0, percent: 0 }] },
  notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
});

const ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
let day = 1;
const nextDay = () => `2028-05-${String(day++).padStart(2, '0')}`;

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, created);
  await pool.end();
  await migratePool.end();
});

async function book(packageKey, { pay = true } = {}) {
  const actor = newCustomerActor(`dep-${randomUUID().slice(0, 6)}`);
  const { booking } = await createBooking(
    pool,
    ctx,
    // Booked as the customer so the same actor can cancel it below.
    { source: 'web', packageKey, localDate: nextDay(), localStart: '10:00', guests: { adults: 10, children: 0 } },
    actor
  );
  created.push(booking.id);
  if (pay) {
    // Pay exactly what the online checkout asked for, THROUGH THE PATH A REAL
    // CARD PAYMENT TAKES. An earlier version of this file used
    // applyManualPayment here, which is the cash path: it computes the status
    // from paid-vs-total and so handled a deposit correctly, while the Stripe
    // path hardcoded 'paid'. Every assertion below therefore passed against a
    // booking shape production never produced. This is the call
    // handleIntentSucceeded makes.
    await withTransaction(pool, (client) =>
      confirmBookingForPayment(client, booking.id, { paidCents: booking.pricing_snapshot.charge_now_cents })
    );
  }
  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [booking.id]);
  return { booking: rows[0], actor };
}

describe('deposits: what is charged, and what comes back', () => {
  test('the online charge is the deposit, while the booking is still worth the full amount', async () => {
    const { booking } = await book('with_deposit');
    assert.equal(booking.total_cents, 10000);
    assert.equal(booking.pricing_snapshot.charge_now_cents, 2500);
    assert.equal(booking.pricing_snapshot.balance_owing_cents, 7500);
    assert.equal(booking.paid_cents, 2500, 'only the deposit has actually been paid');
  });

  test('a paid deposit confirms the booking but does NOT mark it paid', async () => {
    const { booking } = await book('with_deposit');
    assert.equal(booking.state, 'confirmed', 'a deposit booking is a real, confirmed booking');
    assert.equal(
      booking.payment_status,
      'partially_paid',
      'saying "paid" here told the admin a booking with 7500 outstanding was settled'
    );
  });

  test('the balance can still be taken, and that is what settles the booking', async () => {
    const { booking } = await book('with_deposit');
    const after = await withTransaction(pool, (client) => applyManualPayment(client, booking.id, 7500));
    assert.equal(after.paid_cents, 10000);
    assert.equal(after.payment_status, 'paid');
    assert.equal(after.state, 'confirmed');
  });

  test('the online checkout refuses to charge the deposit twice', async () => {
    const { booking } = await book('with_deposit');
    // createOrReuseIntent charges pricing_snapshot.charge_now_cents, so letting
    // a settled-online booking through would take the deposit a second time.
    const { createOrReuseIntent } = await import('../../core/modules/payments/index.js');
    const { createFakePaymentAdapter } = await import('../../core/modules/payments/fake-adapter.js');
    await assert.rejects(
      () => createOrReuseIntent(pool, ctx, createFakePaymentAdapter(), booking.id),
      (err) => err.code === 'ALREADY_PAID'
    );
  });

  test('a non-refundable deposit is withheld even at a 100% refund', async () => {
    const { booking, actor } = await book('with_deposit');
    const quote = await quoteCancel(pool, ctx, booking.id, actor);
    assert.equal(quote.percent, 100, 'the policy itself gives everything back');
    assert.equal(quote.nonRefundableDepositCents, 2500);
    assert.equal(quote.refundCents, 0, 'but the only money paid WAS the deposit');

    const result = await cancelBooking(pool, ctx, booking.id, actor, {});
    assert.equal(result.refundAmountCents, 0);
  });

  test('anything paid ABOVE the deposit still comes back in full', async () => {
    const { booking, actor } = await book('with_deposit');
    // The customer later settles the balance; now 10000 is paid, 2500 of it the deposit.
    await withTransaction(pool, (client) => applyManualPayment(client, booking.id, 7500));
    const quote = await quoteCancel(pool, ctx, booking.id, actor);
    assert.equal(quote.refundCents, 7500, 'everything except the non-refundable deposit');
    const result = await cancelBooking(pool, ctx, booking.id, actor, {});
    assert.equal(result.refundAmountCents, 7500);
  });

  test('a refund never exceeds what was paid, deposit or not', async () => {
    const { booking, actor } = await book('with_deposit');
    const quote = await quoteCancel(pool, ctx, booking.id, actor);
    assert.ok(quote.refundCents <= booking.paid_cents);
  });
});

// The edit delta used to be `new total - paid`, which is only right when a
// confirmed booking has paid its total in full. A deposit booking has not, so
// every edit — even one that changed nothing about the price — asked the
// customer for the entire outstanding balance as an "adjustment".
describe('editing a deposit booking charges the change, not the balance', () => {
  test('an edit that does not change the price asks for nothing', async () => {
    const { booking, actor } = await book('with_deposit');
    const quote = await quoteEdit(pool, ctx, booking.id, { guests: { adults: 10, children: 0 } }, actor);
    assert.equal(quote.newTotalCents, 10000, 'the booking is still worth the same');
    assert.equal(quote.deltaCents, 0, 'this used to be 7500 — the whole balance, on a no-op edit');
    assert.equal(quote.requiresPayment, false);
  });

  test('an edit that raises the price asks only for the extra deposit', async () => {
    const { booking, actor } = await book('with_deposit');
    const quote = await quoteEdit(pool, ctx, booking.id, { guests: { adults: 12, children: 0 } }, actor);
    assert.equal(quote.newTotalCents, 12000);
    // 25% of 12000 is 3000; 2500 of that is already paid.
    assert.equal(quote.deltaCents, 500);
  });

  test('the balance itself is still owed, it is just not this edit\'s business', async () => {
    const { booking } = await book('with_deposit');
    assert.equal(booking.total_cents - booking.paid_cents, 7500);
  });
});

describe('a package without a deposit is unchanged', () => {
  test('an edit that raises the price still charges the difference', async () => {
    const { booking, actor } = await book('full_payment');
    const quote = await quoteEdit(pool, ctx, booking.id, { guests: { adults: 12, children: 0 } }, actor);
    assert.equal(quote.deltaCents, 2000);
    assert.equal(quote.requiresPayment, true);
  });

  test('an edit that lowers the price still refunds the difference', async () => {
    const { booking, actor } = await book('full_payment');
    const quote = await quoteEdit(pool, ctx, booking.id, { guests: { adults: 8, children: 0 } }, actor);
    assert.equal(quote.deltaCents, -2000);
    assert.equal(quote.refundCents, 2000);
  });

  test('full payment is charged and fully refunded', async () => {
    const { booking, actor } = await book('full_payment');
    assert.equal(booking.pricing_snapshot.charge_now_cents, 10000);
    assert.equal(booking.pricing_snapshot.deposit_cents, null);
    assert.equal(booking.paid_cents, 10000);

    const quote = await quoteCancel(pool, ctx, booking.id, actor);
    assert.equal(quote.nonRefundableDepositCents, 0);
    assert.equal(quote.refundCents, 10000, 'nothing is withheld');
  });
});
