# `core/modules/notify`

## What it owns

The `notifications_outbox` table. No other module writes it.

## What it exports

- `enqueue(pool, { dedupeKey, channel, template, payload })` — the one
  insert path, `ON CONFLICT (dedupe_key) DO NOTHING`. `payload` is already
  fully rendered (`{ to, body }` or `{ to, subject, body }`) — never
  re-rendered later against config that might have changed.
- `enqueueBookingConfirmed` / `enqueuePaymentFailed` / `enqueueCancelled` /
  `enqueueRefunded` / `enqueueLatePaymentAutoRefund` — per-event helpers
  that load the booking + customer, resolve templates (real or the generic
  `DEFAULT_TEMPLATES` fallback for a venue still marked `"TODO"`), render,
  and enqueue per enabled channel.
- `sendDueReminders(pool, ctx)` — proactive poll (not event-driven): finds
  confirmed bookings entering each `reminder_hours_before` window and
  queues them. Safe to call every tick; dedupe makes re-entering the window
  a no-op.
- `sendDue(pool, adapters, opts)` — the worker-callable sender.
  `FOR UPDATE SKIP LOCKED`, exponential backoff, a max-attempts cap, and
  the provider message id / last error recorded on the row.
- `wireNotifications(bus, pool, ctx)` — subscribes to the events payments
  (and later edit/move/cancel) emit on the shared event bus. Called once,
  in the **web** process (`server.js`) only — see "Process boundary" below.
- `enqueueAdminAlert` — webhook failures, disputes; routed through the
  generic `admin.alert` bus event so the emitter owns the message text.

## What it must never touch

- `bookings`/`payments`/`refunds` — this module only ever *reads* them (a
  join to get the customer's name/email/phone) to build a message; writing
  state belongs to those modules.
- Live config at *send* time — a queued message's content is frozen the
  moment it's enqueued, exactly like a booking's `pricing_snapshot`.

## Process boundary (important)

The event bus (`core/lib/events.js`) is in-process only. `wireNotifications`
runs in `server.js` (the `web` process, where payment webhooks land) so
`enqueue()` happens there. The `worker` process never touches the bus at
all — it only calls `sendDue`/`sendDueReminders`, which talk to Postgres
directly. The outbox table is the entire hand-off between the two
processes; that's the point of the outbox pattern (BUILD.md 8.5).

## Invariants the tests protect

- A duplicate `dedupe_key` never produces a second send
  (`outbox-dedupe-no-duplicate-sends`).
- A failed send retries with backoff up to a cap, then gives up and records
  `last_error` (`notify-retry-backoff-then-gives-up`).
- Nothing here can roll back or block a booking/payment change — every
  `emit()` happens after the triggering transaction has already committed
  (`notification-failure-never-blocks-booking`).
- An unknown merge field is rejected at **boot** (`core/lib/config.js`),
  not discovered the first time a real message would have gone out broken.
