# `core/modules/payments`

## What it owns

The `payments`, `refunds` and `stripe_events` tables. No other module writes
these.

## What it exports

- `createOrReuseIntent(pool, ctx, adapter, bookingId, opts)` — one active
  intent per booking (bug 4), amount always read from the booking's own
  `pricing_snapshot.charge_now_cents`, never recomputed from live config.
  Rejects an already-`paid` booking with `ALREADY_PAID`.
- `createAdjustmentIntent(pool, ctx, adapter, bookingId, amountCents, reason, opts)`
  — a second, linked intent for an edit's price increase.
- `createRefund(pool, ctx, adapter, { bookingId, amountCents, reason, actorId })`
  — full or partial; amount can never exceed paid minus already-refunded.
- `recordManualPayment(pool, { bookingId, amountCents, method, actorId, actorRole, reason })`
  — cash/EFTPOS/bank transfer, audit-logged, no Stripe call.
- `handleWebhookEvent(pool, ctx, adapter, rawBody, signatureHeader)` — verifies
  the signature, dedupes on `stripe_events.event_id`, dispatches the six
  required event types inside their own transactions.
- `afterpayEligible(config, amountCents)` / `buildDescription(config, booking, pkg)`
  — pure helpers, independently testable.

## What it must never touch

- `bookings` directly. Every payment-triggered change to a booking goes
  through `core/modules/booking`'s exported functions
  (`confirmBookingForPayment`, `releaseBookingForCanceledPayment`,
  `markBookingPaymentStatus`, `applyRefund`, `applyManualPayment`,
  `confirmOrReleaseLatePayment`) — never a raw `UPDATE bookings` from here.
- Live venue config for *how much to charge* an existing booking — only for
  *new* intents (pricing a booking is catalogue's job, done once, at
  `createBooking` time; this module charges what that pricing already
  decided, forever, per hard rule 7).

## Invariants the tests protect

- Exactly one active intent survives 10 concurrent "pay" calls for the same
  booking (`no-double-charge-concurrent-pay`), and the same webhook event
  replayed 5 times has exactly one effect (`no-double-charge-webhook-replay`).
- A `paid` booking rejects a new intent (`paid-booking-rejects-new-intent`).
- The intent `description`/`metadata` are regenerated at every transition —
  never left saying something stale (`payment-description-follows-state`).
- Afterpay is offered only when enabled in config AND the amount is within
  Stripe's NZD range (`afterpay-offered-only-when-eligible`).
- A payment succeeding after its hold expired either confirms (capacity
  still free) or refunds in full automatically (`late-payment-confirms-or-refunds`).
- A refund can never exceed paid minus already-refunded (`refund-never-exceeds-paid`).

## A judgment call worth knowing about

BUILD.md 8.2 says "holds are released immediately on payment failure." This
module only releases the hold on `payment_intent.canceled` (a genuinely
terminal state) — not on every `payment_intent.payment_failed` event, which
Stripe can fire for a single declined attempt while the PaymentIntent
itself stays `requires_payment_method` and the customer can still retry on
the same Payment Element. Releasing the hold on the first declined card
would recreate exactly the kind of "customer mid-booking gets locked out"
failure mode the brief is otherwise full of warnings against. See
DECISIONS.md D4.1.
