# ARCHITECTURE.md: Booking Core

How the system fits together: modules, events, data flow, request pipeline. See `SPEC.md` for requirements and `BUILD.md` for the full brief.

## 1. Process topology

Two long-running processes per venue deployment, plus one-shot scripts:

- **`core/server.js`** — Express HTTP server. Serves the API (`/api/...`), webhooks (`/webhooks/...`), health (`/health`, `/ready`), the customer web app, the admin web app, and the venue's bespoke `site/` as static files.
- **`core/worker.js`** — background job runner. Polls Postgres with `FOR UPDATE SKIP LOCKED` for: expired holds to sweep, outbox notifications to send, reminders to fire, reconciliation-adjacent housekeeping. Safe to run more than one instance (every claim is a row lock, not in-memory state).
- **Scripts** (`scripts/*.mjs`, `*.sh`) — migrations, seed, bundle, venue scaffold, import, backup/restore, deploy/rollback, reconciliation, contrast/sameness checks. Each is a one-shot process, no shared state with the server/worker beyond Postgres.

Both `server.js` and `worker.js` read the same `venue.json` and `.env` at boot and refuse to start on invalid config (R2.6) or an unsafe auth adapter in production (R8.4.1).

## 2. Layering

```
core/api/        <- HTTP boundary only: routing, pipeline, request/response shaping
core/modules/*/  <- business logic, owns its own tables, exports a narrow index.js
core/lib/        <- cross-cutting leaf utilities with no business logic: time, money, config, db, errors, log, ids
core/web/        <- customer + admin frontend (no build step) + shared UI helpers
core/db/migrations/  <- schema, append-only history
venues/<slug>/   <- config + theme + site; zero logic
```

Dependency direction is one-way: `api` depends on `modules`, `modules` depend on `lib`, nothing depends back up. A module never imports another module's internals — only its `index.js`. `lib/` never imports a module. This is what makes the "no venue logic in core" and "one insert path" grep tests meaningful: there's exactly one place each concern can live.

## 3. Module map

| Module | Owns (tables) | Exports (index.js, indicative) | Never touches |
|---|---|---|---|
| `catalogue` | — (reads config only) | `getPublicConfig`, `getPackage`, `getAddon`, `price`, `isSlotOfferable` | DB writes, bookings |
| `booking` | `bookings`, `booking_consumption`, `booking_items`, `blocks` | `createBooking`, `editBooking`, `moveBooking`, `cancelBooking`, `completeBooking`, `markNoShow`, `transition`, `sweepExpiredHolds` | Stripe/Twilio APIs directly, customer auth |
| `payments` | `payments`, `refunds`, `stripe_events` | `createOrReuseIntent`, `handleWebhookEvent`, `refund`, `recordManualPayment`, adapter + fake | booking rows (reads via booking's exports, writes only its own tables) |
| `customers` | `customers` | `verifyToken` (adapter), `getOrCreateCustomer`, `exportCustomerData`, `anonymiseCustomer`, `normalisePhone` | booking/payment tables |
| `notify` | `notifications_outbox` | `enqueue`, `sendDue` (worker-invoked), adapters (twilio/email/fake) | booking/payment tables |
| `admin` | — (reads others via their exports/queries) | admin API handlers, reports | writing another module's tables directly except via their exports |
| `ops` | `schema_migrations`, `rate_limits`, `idempotency_keys` | health/ready handlers, migration runner, rate-limit/idempotency helpers used by `api` middleware | business logic |
| `import` | — (calls `booking.createBooking`) | `importBookings` (dry-run/apply) | direct table inserts |

`audit_log` is written by a small shared helper (`core/lib/audit.js` or similar, decided in Phase 1) callable from any module, since audit entries cross module boundaries by nature; it owns no business logic, only the append.

## 4. Event bus and data flow

An in-process event bus (`core/lib/events.js`, decided in Phase 1) lets modules react to each other without importing each other's internals. Durable transitions are additionally recorded via the outbox table so a crash between "booking confirmed" and "notification queued" cannot lose the notification — the outbox row is written in the same DB transaction as the state change, not dispatched purely in-memory.

Canonical chain (happy path):

```
customer POST /bookings
  -> booking.createBooking()            [one transaction: locks, capacity check, insert held]
  -> emits booking.held
       -> payments.createOrReuseIntent()  [creates PaymentIntent, returns client_secret]
customer completes Payment Element
  -> Stripe sends payment_intent.succeeded webhook
  -> payments.handleWebhookEvent()       [dedupe on stripe_events.event_id, transaction]
  -> emits payment.succeeded
       -> booking.transition(booking, 'PAY_SUCCEEDED')  -> state 'confirmed'
       -> emits booking.confirmed
            -> notify.enqueue(...)       [outbox rows: sms confirmation, email confirmation]
worker.js
  -> sweepExpiredHolds()                 [periodic: expire holds, release consumption, cancel intents]
  -> notify.sendDue()                    [periodic: FOR UPDATE SKIP LOCKED, send outbox rows]
```

Adding a new payment method or a new notification channel touches one module: payments or notify respectively. Booking's state machine does not know Stripe exists; it only reacts to named events (`PAY_SUCCEEDED`, `PAY_FAILED`, ...).

## 5. Request pipeline (the "one API front door")

Every route is registered through a router factory that composes, in fixed order:

1. **request-id** — generate/propagate `X-Request-Id`, attach to `req` and the logger context.
2. **security headers** — helmet (CSP, HSTS, frame-ancestors, etc.), applied globally.
3. **body-size limit** — reject oversized bodies before parsing further.
4. **rate limit** — Postgres-backed, tier selected by route metadata (global/auth/hold/payment/admin/password-reset-style).
5. **auth** — verifies the declared requirement (`public`/`customer`/`staff`/`admin`/`signed-webhook`); populates `req.actor` from verified claims only.
6. **validation** — zod schema for body/query/params declared alongside the route; unknown fields rejected.
7. **handler** — business logic call into a module's exported function; never re-implements steps 1–6.

The factory's signature requires an explicit auth tier per route (`router.get(path, { auth: 'customer', schema }, handler)` shape, exact API decided in Phase 1) — a route that omits it cannot be registered, which is what makes "a route that skips the pipeline cannot be registered" true rather than a style guideline.

Errors from any stage funnel through one error-handling middleware that maps internal errors to the stable envelope `{ error: { code, message, request_id, details? } }`, never leaking stack traces, SQL, or internal names.

## 6. Time, money and config as leaf modules

- `core/lib/time.js` is the only place that does date arithmetic. It wraps Luxon, bound to the venue's configured timezone, and exposes the controllable "now" used by tests to fast-forward without sleeping. Every other module asks `time.js` for "now", for local-date/local-time conversion, and for DST-safe arithmetic — never constructs `Date` offsets itself.
- `core/lib/money.js` is the only place that touches currency math: integer cents in, integer cents out, documented rounding rule (round once per line).
- `core/lib/config.js` loads and zod-validates `venue.json` at boot, computes `config_hash`, and is the sole source other modules query for package/resource/policy data — nobody reads `venue.json` directly.

## 7. Frontend architecture

- **Shared booking flow** (`core/web/`): one set of steps, themed per venue via CSS custom properties (`tokens.css`) and copy (`strings.json`) loaded from `venues/<slug>/theme/`. Core ships the behaviour; the theme ships the look and words. `core/web/ui/` holds small accessible helpers (lightbox, accordion, toast, skeleton, reveal-on-scroll, price ticker, countdown) usable by both the flow and any venue's bespoke site.
- **Bespoke site** (`venues/<slug>/site/`): static HTML/CSS/ES modules served directly by `server.js`, with two narrow read-only endpoints (`/api/public/packages`, `/api/public/availability-summary`) so marketing pages can show live prices/availability without re-implementing pricing or capacity logic.
- **Admin app** (`core/web/admin/`): neutral styling plus one brand accent token; talks to the admin API under the same pipeline with `auth: 'staff'`/`'admin'`.

## 8. Testing architecture

- Unit tests sit beside pure logic (`catalogue.price`, `time.js`, `transition`) with no DB.
- Integration tests spin up against a real Postgres (`TEST_DATABASE_URL`), each file isolated via its own schema, exercising advisory locks, exclusion constraints and real time ranges.
- Regression tests in `tests/regression/` map one-to-one to the named tests in BUILD.md section 9 / SPEC.md R9, each written to fail if its specific protection is removed.
- Security tests in `tests/security/` cover IDOR, auth boundaries, header/CSP presence, secret-pattern grep.
- E2E tests in `tests/e2e/` (Playwright, dev-only) walk the customer and admin flows against fakes, plus the screenshot/interaction checks from section 11.5.

## 9. Why this shape

- One insert path (`createBooking`) + one pricing function (`price`) + one time module are the three choke points that make the production bugs in section 9 structurally impossible rather than merely tested-against.
- The outbox + event bus combination means a crash mid-chain loses no durable side effect, without requiring a message broker.
- Config-as-data plus a hard core/venue boundary is what makes "new venue, zero core changes" true — anything that doesn't fit the schema is a schema extension, never a venue-specific branch.
