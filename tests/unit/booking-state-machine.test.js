// Table-driven over every (state, event) pair (BUILD.md section 6 + the
// `illegal-state-transitions-rejected` regression requirement): every pair
// not explicitly allowed must throw ILLEGAL_TRANSITION.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { transition, BOOKING_STATES, BOOKING_EVENTS, TRANSITIONS } from '../../core/modules/booking/state-machine.js';
import { isAppError, ErrorCodes } from '../../core/lib/errors.js';

describe('booking state machine: transition(state, event)', () => {
  test('every allowed transition in the table succeeds and returns the declared next state', () => {
    for (const [state, events] of Object.entries(TRANSITIONS)) {
      for (const [event, next] of Object.entries(events)) {
        assert.equal(transition(state, event), next, `${state} + ${event} should -> ${next}`);
      }
    }
  });

  test('illegal-state-transitions-rejected: every (state, event) pair not in the table throws ILLEGAL_TRANSITION', () => {
    for (const state of BOOKING_STATES) {
      for (const event of BOOKING_EVENTS) {
        const allowed = TRANSITIONS[state]?.[event];
        if (allowed) continue;
        assert.throws(
          () => transition(state, event),
          (err) => isAppError(err) && err.code === ErrorCodes.ILLEGAL_TRANSITION,
          `${state} + ${event} should be illegal`
        );
      }
    }
  });

  test('terminal states accept no events at all (expired\'s late-payment revival is a deliberate exception inside confirmOrReleaseLatePayment, never exposed as a generic transition)', () => {
    for (const state of ['completed', 'expired', 'cancelled', 'no_show']) {
      for (const event of BOOKING_EVENTS) {
        assert.throws(() => transition(state, event));
      }
    }
  });

  test('rejects an unknown state outright', () => {
    assert.throws(
      () => transition('bogus', 'CONFIRM'),
      (err) => isAppError(err) && err.code === ErrorCodes.ILLEGAL_TRANSITION
    );
  });
});
