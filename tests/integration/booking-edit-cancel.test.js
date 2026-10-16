// Bugs 12 ("move-booking-keeps-payment-and-ref") and 13
// ("edit-price-delta-charges-and-refunds", "edit-excludes-own-consumption"):
// customer edit, admin move, and cancel, all against real Postgres.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createBooking, quoteEdit, editBooking, moveBooking, quoteCancel, cancelBooking, refundPercentForHours } from '../../core/modules/booking/index.js';
import { newCustomerActor, newStaffActor, cleanupBookings } from '../helpers/booking-fixtures.js';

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

function buildEditConfig(suffix) {
  const slotA = `slot_${suffix}`;
  const raw = {
    venue: { slug: 'edittest', name: 'Edit Test Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slotA, name: 'Slot', kind: 'space', capacity: 5, exclusive: false }],
    packages: [
      {
        key: 'edit_pkg', name: 'Edit Package', pricing: { model: 'per_guest', per_guest_cents: 1000 },
        guests: { min: 1, max: 20, children_input: 'stepper' }, duration_min: 60,
        buffer_before_min: 0, buffer_after_min: 0,
        consumes: [{ resource: slotA, units: 'per_guest' }],
        availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '00:00', to: '23:00' }], slot_interval_min: 30, lead_time_hours: 0, max_advance_days: 365 },
        requires_food_choice: false, addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: {
      customer_edit_cutoff_hours: 48,
      max_concurrent_holds_per_customer: 2,
      refund: [{ hours_before: 168, percent: 100 }, { hours_before: 48, percent: 50 }, { hours_before: 0, percent: 0 }],
    },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  };
  const config = validateVenueConfig(raw);
  return { config, configHash: computeConfigHash(config), slotA };
}

function buildCtx(suffix) {
  const { config, configHash, slotA } = buildEditConfig(suffix);
  const time = createTimeService(config.venue.timezone);
  return { ctx: { config, configHash, time }, slotA };
}

async function makeConfirmedBooking(ctx, { localDate, localStart, adults = 2, children = 0 }) {
  const actor = newCustomerActor('editcancel');
  const result = await createBooking(pool, ctx, { source: 'web', packageKey: 'edit_pkg', localDate, localStart, guests: { adults, children } }, actor);
  await pool.query(`UPDATE bookings SET state = 'confirmed', payment_status = 'paid', paid_cents = total_cents WHERE id = $1`, [result.booking.id]);
  const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [result.booking.id]);
  return { booking: rows[0], actor };
}

describe('refundPercentForHours (pure)', () => {
  test('picks the most specific matching tier', () => {
    const policy = [{ hours_before: 168, percent: 100 }, { hours_before: 48, percent: 50 }, { hours_before: 0, percent: 0 }];
    assert.equal(refundPercentForHours(policy, 200), 100);
    assert.equal(refundPercentForHours(policy, 168), 100);
    assert.equal(refundPercentForHours(policy, 100), 50);
    assert.equal(refundPercentForHours(policy, 10), 0);
  });
});

describe('quoteCancel + cancelBooking', () => {
  test('quoteCancel matches the policy percent for how far out the booking is', async () => {
    const { ctx } = buildCtx('qc1');
    const { booking, actor } = await makeConfirmedBooking(ctx, { localDate: '2026-12-20', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    // Backdate starts_at to simulate "200 hours out" (>168h tier -> 100%).
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '200 hours' WHERE id = $1`, [booking.id]);
    const quote = await quoteCancel(pool, ctx, booking.id, actor);
    assert.equal(quote.percent, 100);
    assert.equal(quote.refundCents, booking.paid_cents);
  });

  test('customer cancel applies the policy refund, transitions state, and writes an audit row', async () => {
    const { ctx } = buildCtx('cc1');
    const { booking, actor } = await makeConfirmedBooking(ctx, { localDate: '2026-12-21', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '10 hours' WHERE id = $1`, [booking.id]); // <48h -> 0%

    const { booking: cancelled, refundAmountCents } = await cancelBooking(pool, ctx, booking.id, actor, {});
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(refundAmountCents, 0);

    const { rows: audit } = await pool.query(`SELECT * FROM audit_log WHERE entity = 'bookings' AND entity_id = $1 AND action = 'booking_cancelled'`, [booking.id]);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].before.state, 'confirmed');
    assert.equal(audit[0].after.state, 'cancelled');
  });

  test('a customer cannot cancel someone else\'s booking', async () => {
    const { ctx } = buildCtx('cc2');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2026-12-22', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    const otherActor = newCustomerActor('intruder');
    await assert.rejects(cancelBooking(pool, ctx, booking.id, otherActor, {}), (err) => err.code === 'FORBIDDEN');
  });

  test('admin cancel requires a reason', async () => {
    const { ctx } = buildCtx('cc3');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2026-12-23', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    const adminActor = newStaffActor('admin');
    await assert.rejects(cancelBooking(pool, ctx, booking.id, adminActor, {}), (err) => err.code === 'VALIDATION_ERROR');
  });

  test('admin cancel can override the amount, but never beyond what is available', async () => {
    const { ctx } = buildCtx('cc4');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2026-12-24', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    const adminActor = newStaffActor('admin');

    await assert.rejects(
      cancelBooking(pool, ctx, booking.id, adminActor, { reason: 'goodwill', overrideAmountCents: booking.paid_cents + 1 }),
      (err) => err.code === 'CONFLICT'
    );
    const { refundAmountCents } = await cancelBooking(pool, ctx, booking.id, adminActor, { reason: 'full goodwill refund', overrideAmountCents: booking.paid_cents });
    assert.equal(refundAmountCents, booking.paid_cents);
  });
});

describe('editBooking (customer) — bug 13', () => {
  test('rejects an edit within the customer_edit_cutoff_hours window', async () => {
    const { ctx } = buildCtx('ed1');
    const { booking, actor } = await makeConfirmedBooking(ctx, { localDate: '2026-12-25', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '10 hours' WHERE id = $1`, [booking.id]); // <48h cutoff

    await assert.rejects(editBooking(pool, ctx, booking.id, { guests: { adults: 3, children: 0 } }, actor), (err) => err.code === 'CONFLICT');
  });

  test('a guest-count increase re-prices, increases the delta, and keeps the ref', async () => {
    const { ctx } = buildCtx('ed2');
    const { booking, actor } = await makeConfirmedBooking(ctx, { localDate: '2026-12-26', localStart: '10:00', adults: 2 });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '100 hours' WHERE id = $1`, [booking.id]); // outside cutoff

    const quote = await quoteEdit(pool, ctx, booking.id, { guests: { adults: 4, children: 0 } }, actor);
    assert.ok(quote.deltaCents > 0);
    assert.equal(quote.requiresPayment, true);

    const { booking: edited, deltaCents, ref } = await editBooking(pool, ctx, booking.id, { guests: { adults: 4, children: 0 } }, actor);
    assert.equal(edited.ref, booking.ref);
    assert.equal(ref, booking.ref);
    assert.equal(edited.guests_total, 4);
    assert.equal(deltaCents, quote.deltaCents);
  });

  test('a guest-count decrease produces a negative delta (refund due)', async () => {
    const { ctx } = buildCtx('ed3');
    const { booking, actor } = await makeConfirmedBooking(ctx, { localDate: '2026-12-27', localStart: '10:00', adults: 4 });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '100 hours' WHERE id = $1`, [booking.id]);

    const { deltaCents } = await editBooking(pool, ctx, booking.id, { guests: { adults: 2, children: 0 } }, actor);
    assert.ok(deltaCents < 0);
  });

  test('edit-excludes-own-consumption: moving a booking to overlap its own former slot never self-blocks', async () => {
    const { ctx } = buildCtx('ed4');
    const { booking, actor } = await makeConfirmedBooking(ctx, { localDate: '2026-12-28', localStart: '10:00', adults: 2 });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '100 hours' WHERE id = $1`, [booking.id]);

    // Same date/time, just more guests — the booking's own prior consumption
    // at this exact slot must not count against itself.
    await assert.doesNotReject(editBooking(pool, ctx, booking.id, { localDate: '2026-12-28', localStart: '10:00', guests: { adults: 5, children: 0 } }, actor));
  });

  test('an edit that would exceed capacity (excluding itself) still fails', async () => {
    const { ctx } = buildCtx('ed5');
    const { booking: a, actor: actorA } = await makeConfirmedBooking(ctx, { localDate: '2026-12-29', localStart: '10:00', adults: 1 });
    createdBookingIds.push(a.id);
    const { booking: b } = await makeConfirmedBooking(ctx, { localDate: '2026-12-29', localStart: '10:00', adults: 4 });
    createdBookingIds.push(b.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '100 hours' WHERE id = ANY($1)`, [[a.id, b.id]]);

    // Capacity is 5; b already holds 4 at this slot. a growing to 2 more (total 1+2=3, but b's 4 + a's new 2 = 6 > 5) must fail.
    await assert.rejects(
      editBooking(pool, ctx, a.id, { guests: { adults: 2, children: 0 } }, actorA),
      (err) => err.code === 'SLOT_UNAVAILABLE'
    );
  });
});

describe('moveBooking (admin) — bug 12: move-booking-keeps-payment-and-ref', () => {
  test('requires a reason', async () => {
    const { ctx } = buildCtx('mv1');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2026-12-30', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    const adminActor = newStaffActor('admin');
    await assert.rejects(moveBooking(pool, ctx, booking.id, { localStart: '11:00' }, adminActor, {}), (err) => err.code === 'VALIDATION_ERROR');
  });

  test('has no cutoff — works even hours before the start, unlike a customer edit', async () => {
    const { ctx } = buildCtx('mv2');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2026-12-31', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    await pool.query(`UPDATE bookings SET starts_at = now() + interval '2 hours' WHERE id = $1`, [booking.id]); // well within any customer cutoff
    const adminActor = newStaffActor('admin');

    const { booking: moved, ref } = await moveBooking(pool, ctx, booking.id, { localStart: '11:00' }, adminActor, { reason: 'venue double-booked, moved by staff' });
    assert.equal(moved.local_start.slice(0, 5), '11:00');
    assert.equal(moved.ref, booking.ref);
    assert.equal(ref, booking.ref);
  });

  test('moving a paid booking keeps the same booking id — payments stay linked by booking_id, never re-created', async () => {
    const { ctx } = buildCtx('mv3');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2027-01-02', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    const adminActor = newStaffActor('admin');

    const { booking: moved } = await moveBooking(pool, ctx, booking.id, { localStart: '12:00' }, adminActor, { reason: 'customer requested a later time' });
    assert.equal(moved.id, booking.id);
    assert.equal(moved.paid_cents, booking.paid_cents);
    assert.equal(moved.payment_status, 'paid');
  });

  test('waiveDelta zeroes the reported delta even though total_cents reflects the real new price', async () => {
    const { ctx } = buildCtx('mv4');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2027-01-03', localStart: '10:00', adults: 2 });
    createdBookingIds.push(booking.id);
    const adminActor = newStaffActor('admin');

    const { booking: moved, deltaCents, rawDeltaCents } = await moveBooking(pool, ctx, booking.id, { guests: { adults: 4, children: 0 } }, adminActor, { reason: 'goodwill upgrade', waiveDelta: true });
    assert.equal(deltaCents, 0);
    assert.ok(rawDeltaCents > 0, 'the real delta is still reported for visibility, just not acted on');
    assert.equal(moved.total_cents, moved.guests_total * 1000);
  });

  test('writes an audit row distinct from a customer edit (action: booking_moved)', async () => {
    const { ctx } = buildCtx('mv5');
    const { booking } = await makeConfirmedBooking(ctx, { localDate: '2027-01-04', localStart: '10:00' });
    createdBookingIds.push(booking.id);
    const adminActor = newStaffActor('admin');
    await moveBooking(pool, ctx, booking.id, { localStart: '13:00' }, adminActor, { reason: 'audit check' });

    const { rows } = await pool.query(`SELECT action FROM audit_log WHERE entity = 'bookings' AND entity_id = $1`, [booking.id]);
    assert.ok(rows.some((r) => r.action === 'booking_moved'));
  });
});
