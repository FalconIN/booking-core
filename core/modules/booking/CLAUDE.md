# `core/modules/booking`

## What it owns

The `bookings`, `booking_consumption` and `booking_items` tables. No other
module writes these (hard rule 4) — the catalogue module only reads config
and prices, it never touches the database; payments/notify read bookings by
id and react to its events, they don't write booking rows directly.

## What it exports

- `createBooking(pool, ctx, input, actor)` — the single entry point for
  every booking insert (web, admin, import). `ctx = { config, time,
  configHash }`. Re-prices server-side, checks capacity under advisory
  locks, inserts the booking in `held` plus its consumption and item rows.
- `requestHold(pool, ctx, input, actor, context)` — the web-only wrapper:
  idempotency (`Idempotency-Key` semantics), hold resumption, and the
  per-customer/IP/phone rate limit with resume. Admin and import call
  `createBooking` directly; this extra layer doesn't apply to them.
- `transition(state, event)` — the one function that changes
  `bookings.state`. Throws `ILLEGAL_TRANSITION` on anything not in the
  table. Pure — callers apply the returned state themselves.
- `lazilyExpireHolds(client, time)` / `sweepExpiredHolds(pool, time)` —
  hold expiry, usable inline (write path) or from the worker's poll loop.
- `abandonHold(pool, bookingId, actor)` — explicit customer-initiated
  release of a held booking.
- `resolveConsumption(config, pkg, guestsTotal)` / `assertCapacityAvailable(client, {...})`
  — capacity resolution and the overlap check, split out so they're testable
  without a running transaction wrapper.
- `quoteEdit` / `editBooking` (customer, cutoff-enforced) and `quoteCancel` /
  `cancelBooking` (customer: policy refund; admin: any amount + reason) and
  `moveBooking` (admin: no cutoff, reason required, `waiveDelta` option).
  Each returns `{ deltaCents }` or `{ refundAmountCents }` for the caller to
  act on via `payments.createAdjustmentIntent`/`createRefund` — this module
  never calls into payments itself (see "what it must never touch").
- `refundPercentForHours(policy, hoursBeforeStart)` — the pure refund-policy
  lookup shared by `quoteCancel`/`cancelBooking`.

## What it must never touch

- `customers` rows directly — go through `core/modules/customers`'s exported
  functions (`findOrCreateCustomerByAuthUid`, `createWalkInCustomer`).
- `payments` module code, even though `payments` imports *from* this module
  (`confirmBookingForPayment` etc.) — the reverse would be a cycle. Edit/
  move/cancel return a delta/refund amount; the caller (an API route)
  orchestrates the actual payments call. `notifications_outbox` is reacted
  to via the event bus (`ctx.bus?.emit(...)`), never written directly.
- Raw `Date` arithmetic or its own DST reasoning — always go through
  `core/lib/time.js`. `formatLocalDate`'s Date-branch (defense in depth
  only — `core/lib/db.js` configures pg to never hand back a DATE column
  as a `Date` in the first place) uses local getters, never
  `toISOString()`/`getUTC*` — see DECISIONS.md D6.3 for the bug that taught
  us why that distinction matters.

## Invariants the tests protect

- No code path other than `createBooking` inserts into `bookings` or
  `booking_consumption` (`all-inserts-go-through-createBooking`).
- A stale hold can never block a real booking, sweeper or not
  (`orphaned-hold-never-blocks`).
- Exactly the available capacity succeeds under 50 parallel requests, with
  zero flakes (`no-double-booking-under-concurrency`).
- An admin, phone or import booking blocks the slot exactly like a web
  booking (`admin-booking-blocks-slot`).
- Rate limiting on hold creation counts new holds only — an identical
  in-flight hold is resumed, never rejected (`session-rate-limit-resumes-not-rejects`).
- Guest counts are validated server-side regardless of what widget
  collected them (`guest-counts-validated`).
- Non-hour durations and buffers overlap correctly across both NZ DST
  transitions (`overlapping-durations-block-correctly`, `dst-boundaries-nz`).
