// The one function that owns every bookings.state change (hard rule 4's
// sibling for state, BUILD.md section 6: "One function, transition(booking,
// event), owns every change. Illegal transitions throw ILLEGAL_TRANSITION.").
//
// payment_status is a separate state machine owned by the payments module
// (Phase 4) — this governs bookings.state only.

import { AppError, ErrorCodes } from '../../lib/errors.js';

export const BOOKING_STATES = ['held', 'confirmed', 'completed', 'expired', 'cancelled', 'no_show'];
export const BOOKING_EVENTS = ['CONFIRM', 'EXPIRE', 'CANCEL', 'COMPLETE', 'NO_SHOW'];

const TRANSITIONS = {
  held: { CONFIRM: 'confirmed', EXPIRE: 'expired', CANCEL: 'cancelled' },
  confirmed: { CANCEL: 'cancelled', COMPLETE: 'completed', NO_SHOW: 'no_show' },
  completed: {},
  // 'expired' stays fully terminal in the *general* table on purpose: a
  // generic caller must never be able to confirm an expired booking
  // without first re-checking capacity (bug 19's late-payment path — the
  // slot may have been given to someone else in the meantime). That
  // narrow, already-capacity-verified revival is handled as a deliberate
  // exception inside confirmOrReleaseLatePayment itself (core/modules/
  // booking/index.js), not exposed here as a transition anyone could take.
  expired: {},
  cancelled: {},
  no_show: {},
};

// Pure: given a current state and an event, returns the next state or
// throws. Callers apply the returned state to the row themselves (this
// function never touches the database), so it's usable from createBooking's
// transaction, the sweeper, and admin actions alike.
export function transition(state, event) {
  const row = TRANSITIONS[state];
  if (!row) {
    throw new AppError(ErrorCodes.ILLEGAL_TRANSITION, `unknown booking state "${state}"`, { status: 409, details: { state, event } });
  }
  const next = row[event];
  if (!next) {
    throw new AppError(ErrorCodes.ILLEGAL_TRANSITION, `cannot apply "${event}" to a booking in state "${state}"`, { status: 409, details: { state, event } });
  }
  return next;
}

export { TRANSITIONS };
