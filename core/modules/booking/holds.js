// Hold expiry (BUILD.md 8.2 "Holds and expiry"). Two entry points sharing
// one core operation:
// - lazilyExpireHolds(client, time): run inside createBooking's own
//   transaction, right after the advisory locks, so a stale hold can never
//   block a new booking regardless of whether the sweeper has run yet.
// - sweepExpiredHolds(pool, time): the worker's poll-loop call, same logic
//   in its own transaction, safe to run from more than one worker instance
//   (hard rule 5 — no in-memory state; every claim here is a WHERE-scoped
//   UPDATE, not a lock held across processes).
//
// Releasing consumption on expiry (bug 3: "orphaned slot locks blocked real
// customers") is done in the same statement set, not left for a later pass.

import { withTransaction } from '../../lib/db.js';
import { transition } from './state-machine.js';
import { notFound, forbidden } from '../../lib/errors.js';

export async function lazilyExpireHolds(client, time) {
  const { rows } = await client.query(
    `UPDATE bookings SET state = 'expired', updated_at = now(), version = version + 1
       WHERE state = 'held' AND hold_expires_at IS NOT NULL AND hold_expires_at < $1
       RETURNING id`,
    [time.now().toISO()]
  );
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id);
    await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = ANY($1::uuid[])', [ids]);
  }
  return rows.map((r) => r.id);
}

export async function sweepExpiredHolds(pool, time) {
  return withTransaction(pool, (client) => lazilyExpireHolds(client, time));
}

// Explicit abandon (BUILD.md: "Holds are released immediately on payment
// failure, cancellation and explicit abandon"). Payment-failure release is
// Phase 4's concern (it happens inside the payments module on a webhook);
// this covers the customer-initiated "I don't want this hold anymore" case.
export async function abandonHold(pool, bookingId, actor) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    const booking = rows[0];
    if (!booking) throw notFound('booking not found');
    if (actor.role === 'customer') {
      const owner = await client.query('SELECT 1 FROM customers WHERE id = $1 AND auth_uid = $2', [booking.customer_id, actor.uid]);
      if (owner.rows.length === 0) throw forbidden('not your booking');
    }
    const nextState = transition(booking.state, 'CANCEL');
    await client.query(
      `UPDATE bookings SET state = $1, cancelled_at = now(), cancel_reason = 'abandoned', updated_at = now(), version = version + 1 WHERE id = $2`,
      [nextState, bookingId]
    );
    await client.query('UPDATE booking_consumption SET active = false WHERE booking_id = $1', [bookingId]);
    return bookingId;
  });
}
