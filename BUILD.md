# BUILD.md: Booking Core (one-shot build brief)

You are Claude Code. Read this entire file before writing any code. It is the spec, the rulebook and the acceptance test. Then build it phase by phase without stopping to ask questions, unless a stop condition in section 0 applies.

---

## 0. Operating rules

**Where you are working**
- A fresh, empty git repo on a development machine. This is NOT a production server.
- Never SSH anywhere. Never touch a live site, a live database or a live payment account. Never read or write outside this repo folder, except reading `./reference/` if it exists.
- Never use real credentials. Stripe: test mode keys only, or the built-in fake. Twilio: fake adapter unless test credentials are in `.env`. Firebase: the dev auth adapter (section 8.4) unless a test project is configured. If you cannot verify something against a real service, say so in the final report. Do not pretend you did.
- Do not read, print or log the contents of any `.env` file. Only `.env.example` is yours to write.

**Reference material**
- If `./reference/www/` exists, it is a read-only copy of the production Wonder World Westgate (WWW) booking platform with secrets and data stripped. Read all of it before Phase 0 ends. It contains behaviour learned the hard way.
- Where the reference conflicts with this brief, this brief wins. Record every divergence in `DECISIONS.md`.
- If the reference does not exist, build from this brief alone and list every assumption in `DECISIONS.md`.
- Never copy customer data, real emails, real phone numbers or real keys into the repo, fixtures or tests. Fixtures use obviously fake data.

**Process**
- Phase 0 is writing the spec docs. No application code until `SPEC.md`, `ARCHITECTURE.md`, `DECISIONS.md` and `STATUS.md` exist.
- Tests first for anything involving money, time, capacity, state transitions, auth or concurrency. Tests are deliverables, not decoration.
- One commit per phase minimum, message format `phase N: <what>`. Update `STATUS.md` (a checklist of every phase and sub-item) after every phase, so a fresh session can resume from it alone.
- Each phase has a gate (section 13). Do not start the next phase until the gate passes.
- Context budget: if you are running low, finish the current sub-item, bring `STATUS.md` fully up to date, commit, and stop cleanly. A clean stop is better than half-written files.

**Quality bar**
- Correctness first, then clarity, then brevity. Code size is not a goal here. Missing validation, missing tests or missing error handling is a bug.
- Write complete files. Never write placeholders like "...rest of code" or stub functions that silently do nothing. Anything intentionally unfinished goes in the "Stubs" list of the final report.
- Never skip, disable or loosen a failing test to get green. Fix the code. If a test is genuinely wrong, fix it and explain why in `DECISIONS.md`.
- Comments explain why, not what.

**Stop conditions (the only times you stop and ask)**
1. You would have to run something destructive or irreversible outside this repo.
2. Something requires a real secret that cannot be faked and blocks all further progress.
3. This brief contradicts itself in a way that cannot be resolved by choosing the safer option.

For everything else: choose the safest, simplest option, record it in `DECISIONS.md` with a one-line reason, and continue.

**Skills (use if available, otherwise follow the rules inline)**
- `spec-driven-development`, `test-driven-development`, `security-and-hardening`, `frontend-ui-engineering`, `debugging-and-error-recovery`.
- `source-driven-development`: before writing any Stripe, Firebase or Twilio integration code, check the current official documentation. Do not rely on memory for API shapes, Afterpay support, minimum and maximum amounts, or webhook event names. If you cannot reach the docs, mark the code `TODO(verify)` and list it in the final report.
- If a "lazy / shortest diff" mode is active, ignore its bias for this build. Specs, tests and security work are required deliverables.

---

## 1. Mission

Build **Booking Core**: a reusable, single-tenant booking platform that can be deployed for a new venue by writing one config file and one theme folder, with no changes to core code.

It is extracted from two real deployments:
- **Wonder World Westgate (WWW)**: a kids' party and play venue. Live, real money, about 190 bookings and 580 customers. Every bug in section 9 happened here.
- **Rebound (ReboundNZ)**: a trampoline park being migrated off another provider. The owner wants a full admin dashboard (today's overview, booking management with sort, filter and search, cancel and edit flows) and needs existing bookings imported from the previous system.

Target market for future clients: NZ kids' party venues, trampoline parks, escape rooms, and later appointment-style trades. v1 targets venues (sessions, parties, hires). The data model must not preclude appointment-style services (durations, buffers, staff as resources). Do not build trade-specific UI.

**The three layers (the core idea)**
1. **Core** (`core/`): identical for every venue. Booking engine, pricing, payments, customers, notifications, admin, ops, API, security.
2. **Venue config** (`venues/<slug>/venue.json`): data only. Packages, prices, slots, capacity, add-ons, policies, message templates.
3. **Brand layer** (`venues/<slug>/theme/` and `venues/<slug>/site/`): the theme skins the shared booking flow (tokens, fonts, copy, images, motion). The site is the venue's own marketing pages (home, packages, gallery, FAQ, contact), designed from scratch for each brand. Presentation and interaction only, never booking, pricing or payment logic. See section 11.

**Non-goals for v1**
- Multi-tenant SaaS. Each venue is its own deployment, database and `.env`.
- Native mobile apps. Web only, mobile-first.
- Marketing automation. Transactional messages only.
- Card data handling. Cards never touch our servers (Stripe Payment Element only).

---

## 2. Hard rules (violating any of these is a failed build)

1. **No venue-specific logic in `core/`.** No `if (venue === ...)`, no venue slugs, no venue names in core code. A test greps `core/` for every slug in `venues/` and fails on a match.
2. **All money is integer cents (NZD).** No floats anywhere near money. GST handling per section 7.
3. **All time logic lives in one module**, `core/lib/time.js`. No other file does date arithmetic or uses raw `Date` offsets. Storage is `timestamptz` in UTC plus the venue-local date and time. The venue timezone comes from config.
4. **Every booking is created through one function**, `createBooking()` in the booking module. No other code path inserts into `bookings` or `booking_consumption`. A test greps for this.
5. **No in-memory state that assumes a single process.** Rate limits, idempotency, holds and job locks live in Postgres.
6. **Config is validated at boot** with a strict schema. Invalid config means the process refuses to start with a clear message.
7. **Existing bookings never change when config changes.** Each booking stores a `pricing_snapshot` and `config_hash`.
8. **Webhooks are idempotent and signature-verified.** Every handler is safe to run twice.
9. **No secrets in code, logs, fixtures or error messages.** Env only, validated at boot.
10. **No hard-coded hostnames, IPs or domains.** All env or config. A test greps for IPv4 literals.
11. **SQL is parameterised only.** No string-built queries. A test greps for template-literal SQL with interpolation.
12. **Server-side authority.** The client never decides price, availability, role, ownership or expiry. It only displays what the server returns.

---

## 3. Stack and dependency policy

- Node.js 22 LTS, ESM, Express. PostgreSQL 16. Target: Ubuntu 24.04, PM2.
- Allowed dependencies (anything else needs a `DECISIONS.md` entry with a reason): `express`, `pg`, `firebase-admin`, `stripe`, `twilio`, `zod`, `helmet`, `luxon`, `nodemailer`, `pino`.
- Tests: built-in `node:test` and built-in `fetch` against an ephemeral server. No test framework dependency.
- Migrations: numbered plain SQL files plus a tiny runner (about 60 lines). No ORM.
- Frontend: no build step. ES modules, web components or plain DOM, CSS custom properties. Stripe.js and the Firebase web SDK load from their official CDNs with pinned versions (Stripe requires its own CDN). The CSP must allow exactly these and nothing else.
- Jobs: a separate `worker.js` process (own PM2 app) using `FOR UPDATE SKIP LOCKED`. Safe to run more than one.
- Dev-only: `playwright` (devDependency) for screenshot and interaction tests in section 11. Never shipped in a bundle.
- Dev: `docker-compose.yml` with Postgres only. A `.env.example` lists every variable with a comment.

---

## 4. Repo layout

```
booking-core/
  BUILD.md  SPEC.md  ARCHITECTURE.md  DECISIONS.md  STATUS.md  RUNBOOK.md  ONBOARDING.md
  CLAUDE.md                       rules for future Claude Code sessions (section 14)
  package.json  .env.example  docker-compose.yml  ecosystem.config.cjs
  core/
    api/            router, middleware (auth, rate-limit, validation, errors, request-id), webhooks
    lib/            time.js  money.js  config.js  db.js  errors.js  log.js  ids.js
    modules/
      booking/      CLAUDE.md  engine, state machine, holds, capacity, edit/move/cancel
      catalogue/    CLAUDE.md  config reader, pricing engine, availability rules
      payments/     CLAUDE.md  stripe adapter + fake, intents, webhooks, refunds, adjustments, ledger
      customers/    CLAUDE.md  auth adapters (firebase + dev), profiles, privacy tools
      notify/       CLAUDE.md  outbox, adapters (twilio, email, fake), templates, reminders
      admin/        CLAUDE.md  admin API, reports, audit
      ops/          CLAUDE.md  health, migrations runner, backup, deploy support
      import/       CLAUDE.md  CSV import with dry-run
    web/            customer app (no build step), admin app, base.css, countdown.js
    db/migrations/  0001_init.sql ...
    worker.js  server.js
  venues/
    wonderworld/    venue.json  DESIGN.md  theme/ (claymorphism)  site/
    rebound/        venue.json  DESIGN.md  theme/  site/
    _template/      venue.json  DESIGN.md  theme/  site/   (scaffold source; site/ is a bare skeleton, not a design)
  reference/        (optional, read-only, not committed)
  scripts/          bundle.mjs  venue-new.mjs  theme-contrast.mjs  seed.mjs  backup.sh  restore-test.sh  deploy.sh  rollback.sh  check.mjs
  tests/
    unit/  integration/  regression/  security/  e2e/
```

---

## 5. Architecture principles (the net)

- Modules own their tables. No module writes another module's tables. Cross-module calls go through the target module's exported functions in its `index.js` only.
- Modules communicate through a small in-process event bus backed by the outbox table where durability matters. Example chain: `booking.held` then payments creates the intent, `payment.succeeded` then booking confirms, `booking.confirmed` then notify queues the SMS and email. Adding Afterpay or a new notification touches one module only.
- One API front door: every request passes request-id, security headers, body-size limit, rate limit, auth, validation, then the handler. Handlers never repeat these checks, and a route that skips the pipeline cannot be registered (the router factory enforces it).
- The coloured "per venue" layer contains data only. If you feel the urge to write venue logic in core, express it as config instead and extend the config schema.
- Each module has a `CLAUDE.md` stating: what it owns, what it exports, what it must never touch, and the invariants tests protect.

---

## 6. Domain model (Postgres)

One deployment is one venue, so there is no `venue_id`. Money columns are `integer` cents with `CHECK (>= 0)` unless noted. Use `timestamptz` for instants. Enable `btree_gist`.

| Table | Key columns and constraints |
|---|---|
| `schema_migrations` | `version` pk, `applied_at` |
| `customers` | `id`, `auth_uid` unique, `email`, `phone_e164`, `name`, `created_at`, `anonymised_at` |
| `bookings` | `id`, `ref` unique (6 chars, unambiguous alphabet, no 0/O/1/I/L), `customer_id`, `package_key`, `state`, `payment_status`, `starts_at`, `ends_at`, `local_date`, `local_start`, `duration_min`, `guests_total`, `guests_children`, `notes`, `dietary_notes`, `source` (`web`/`admin`/`import`), `hold_expires_at`, `confirmed_at`, `cancelled_at`, `cancel_reason`, `total_cents`, `paid_cents`, `refunded_cents`, `currency`, `pricing_snapshot jsonb`, `config_hash`, `created_by`, `version` (optimistic lock), `created_at`, `updated_at`. `CHECK (ends_at > starts_at)`, `CHECK (guests_children <= guests_total)`. |
| `booking_consumption` | `booking_id`, `resource_key`, `units`, `during tstzrange`, `active bool`, `exclusive bool`. GiST index on `(resource_key, during)`. `EXCLUDE USING gist (resource_key WITH =, during WITH &&) WHERE (exclusive AND active)` as defence in depth. |
| `booking_items` | `id`, `booking_id`, `addon_key`, `variant_key` nullable, `quantity > 0`, `unit_price_cents`, `charge_at` (`booking`/`checkout`/`arrival`), `line_total_cents`. **One row per variant.** Never a delimited string of flavours. |
| `blocks` | `id`, `resource_key` nullable (null means whole venue), `during tstzrange`, `reason`, `created_by`. Counts as full consumption. |
| `payments` | `id`, `booking_id`, `kind` (`initial`/`adjustment`/`manual`), `provider` (`stripe`/`manual`), `provider_ref`, `amount_cents`, `status`, `method`, `idempotency_key`, `created_at`. Partial unique index: at most one non-terminal `initial` payment per booking. |
| `refunds` | `id`, `payment_id`, `amount_cents`, `reason`, `provider_ref`, `status`, `created_by` |
| `stripe_events` | `event_id` pk, `type`, `received_at`, `processed_at`, `error` |
| `idempotency_keys` | `scope`, `key`, `request_hash`, `response jsonb`, `created_at`. Unique `(scope, key)`. |
| `rate_limits` | `bucket`, `window_start`, `count`. Pk `(bucket, window_start)`. |
| `notifications_outbox` | `id`, `dedupe_key` unique, `channel`, `template`, `payload jsonb`, `status`, `attempts`, `next_attempt_at`, `provider_ref`, `last_error` |
| `audit_log` | `id`, `at`, `actor_id`, `actor_role`, `action`, `entity`, `entity_id`, `before jsonb`, `after jsonb`, `ip`, `request_id`. Append-only: the app DB role has INSERT and SELECT only. |

Two DB roles: a migration role (owner) and an app role (least privilege, no DDL, no UPDATE or DELETE on `audit_log`).

**State machine**
- `bookings.state`: `held` then `confirmed` then `completed`. Also `held` then `expired`, `held`/`confirmed` then `cancelled`, `confirmed` then `no_show`.
- `bookings.payment_status`: `unpaid`, `processing`, `paid`, `partially_refunded`, `refunded`, `failed`.
- One function, `transition(booking, event)`, owns every change. Illegal transitions throw `ILLEGAL_TRANSITION`. A table-driven test covers every state and event pair.

---

## 7. Venue config

`venues/<slug>/venue.json`, validated by a strict zod schema in `core/lib/config.js` (unknown keys rejected, cross-references checked: every `consumes.resource` exists, every `addons` key exists, every window is valid, durations are positive). `config_hash` is a stable hash of the parsed config.

```jsonc
{
  "venue": { "slug": "wonderworld", "name": "Wonder World Westgate", "timezone": "Pacific/Auckland",
             "currency": "NZD", "locale": "en-NZ", "domains": ["TODO"], "contact": { "email": "TODO", "phone": "TODO" } },
  "tax": { "gst_registered": false, "rate": 0.15, "prices_include_tax": true, "number": null },
  "resources": [
    { "key": "main_floor", "name": "Main floor", "kind": "space", "capacity": 300, "exclusive": false },
    { "key": "neon_room",  "name": "Neon Room",  "kind": "room",  "capacity": 1,   "exclusive": true  }
  ],
  "packages": [
    { "key": "whole_venue_hire", "name": "Whole Venue Hire",
      "pricing": { "model": "flat", "flat_cents": 289900 },
      "guests": { "min": 1, "max": 300, "children_input": "text" },
      "duration_min": 120, "buffer_before_min": 0, "buffer_after_min": 0,
      "consumes": [ { "resource": "*", "units": "all" } ],
      // Known facts: flat $2,899, Sunday to Tuesday evenings, 1 to 300 guests.
      // PLACEHOLDERS, not facts: duration_min, the window hours and slot_interval_min. Replace from reference/www or leave TODO(verify).
      "availability": { "days": ["sun","mon","tue"], "windows": [ { "from": "17:00", "to": "21:00" } ],
                        "slot_interval_min": 30, "lead_time_hours": 24, "max_advance_days": 180 },
      "requires_food_choice": false, "addons": [] }
    // TODO(verify against reference/www): Self Catered, Neon Room, Private Hire, standard party packages,
    // Friday/Saturday 17:30-19:00 slot, 1h30 slot. Do not invent prices: copy from reference or leave TODO.
  ],
  "addons": [
    { "key": "pizza", "name": "Pizza", "unit_price_cents": 0, "charge_at": "checkout",
      "selection": "split_across_variants",
      "variants": [ { "key": "TODO", "name": "TODO", "price_delta_cents": 0, "dietary": [] } ] },
    { "key": "nuggets", "name": "Chicken nuggets", "charge_at": "checkout", "selection": "single",
      "variants": [ { "key": "gf", "name": "Gluten-free chicken nuggets", "price_delta_cents": 500, "dietary": ["gluten_free"] } ] }
    // price of the gluten-free nuggets is 500 cents as charged to customers in production: verify against reference.
  ],
  "payments": { "options": ["full", "afterpay"], "hold_minutes": 15, "processing_extension_minutes": 10 },
  "policies": {
    "customer_edit_cutoff_hours": 48,
    "max_concurrent_holds_per_customer": 2,
    "refund": [ { "hours_before": 168, "percent": 100 }, { "hours_before": 48, "percent": 50 }, { "hours_before": 0, "percent": 0 } ]
  },
  "notifications": { "sms": { "enabled": true }, "email": { "enabled": true }, "reminder_hours_before": [24], "templates": "TODO" },
  "theme": "clay"
}
```

Config capabilities the schema and engine MUST support:
- **Pricing models:** `flat`, `per_guest`, `per_child_plus_adult` (separate adult and child cents), each with optional `minimum_total_cents`. Add-ons: per unit, with variant price deltas.
- **Consumption:** a package consumes resources as `per_guest`, a fixed number, or `all` (exclusive of everything, used for whole-venue hire). `resource: "*"` means every resource.
- **Availability rules per package:** days of week, time windows, explicit slot starts or an interval, lead time, max advance, per-day overrides (different slots on Friday/Saturday), and venue closure blocks (admin-created).
- **Durations:** arbitrary (60, 90, 120...). Slots of different lengths overlap correctly. Optional buffers before and after, counted as consumption.
- **Add-on selection modes:** `single`, `split_across_variants` (a total quantity divided among flavours, must sum exactly), and `charge_at`: `checkout` (default, charged in the online payment) or `arrival` (recorded as "collect on arrival", never charged online, shown on the run sheet).
- **Guest input:** adults and children, min and max, `children_input` of `stepper` or `text` (the widget varies; the server validation does not).
- **Payment options:** `full` and `afterpay`. The schema leaves room for `deposit` but it is disabled and unbuilt in v1.
- **Tax:** prices GST-inclusive by default. If `gst_registered`, receipts and the admin show the GST component (15%) and the GST number. If not registered, show no tax lines.

`scripts/venue-new.mjs --slug=foo` scaffolds `venues/foo` from `venues/_template`, with every field commented and a validation run at the end.

---

## 8. Module specifications

### 8.1 Catalogue and pricing (`modules/catalogue`)
- Reads and validates config; exposes `getPublicConfig()`, `getPackage(key)`, `getAddon(key)`.
- **Pricing is one pure function:** `price(config, selection) -> { lines[], subtotal_cents, tax_cents, total_cents, charge_now_cents, collect_on_arrival_cents }`. It is used by quotes, checkout, edit, admin and import. The client never computes a price that matters.
- Table-driven unit tests cover: flat, per-guest, per-child-plus-adult, minimums, variant deltas, split selections, extra food at checkout, arrival-charged lines excluded from `charge_now_cents`, GST inclusive and exclusive, rounding (round once per line, document the rule).
- Availability rules (`isSlotOfferable(config, package, localDate, localStart)`) are pure and separately tested.

### 8.2 Booking engine (`modules/booking`)
**`createBooking(input, actor)`** is the single entry point (web, admin, import all call it):
1. Validate input (zod), guest counts, package rules, lead time, max advance.
2. Re-price server-side from config. Ignore any client-sent price.
3. In ONE transaction:
   - Take `pg_advisory_xact_lock` keyed on `(resource_key, local_date)` for every resource consumed, in sorted order (prevents deadlocks).
   - Lazily deactivate expired holds that overlap (`UPDATE ... WHERE hold_expires_at < now()`), so a stale hold can never block.
   - Sum overlapping active consumption plus blocks per resource using time-range overlap, including buffers. If any resource would exceed capacity, or an exclusive resource overlaps, rollback and return `409 SLOT_UNAVAILABLE`.
   - Insert the booking in `held` with `hold_expires_at`, its consumption rows, items (one row per variant) and the `pricing_snapshot`.
4. Return the booking plus `{ expires_at, server_now }`. **`expires_at` is the single source of truth for every timer.**

Holds and expiry:
- Every hold has `hold_expires_at`. Availability queries and capacity counts ignore holds past expiry whether or not the sweeper has run.
- The worker sweeper expires stale holds, releases consumption, and cancels any open payment intent.
- Holds are released immediately on payment failure, cancellation and explicit abandon.
- If payment is `processing` (for example an Afterpay redirect) when the hold would expire, extend once by `processing_extension_minutes`. Extend only if capacity is still held by this booking.
- **Late payment:** if a payment succeeds after a hold expired, re-check capacity in a transaction. If still free, confirm. If not, refund in full automatically, notify the customer and alert admin. Never leave a customer charged without a booking.

Other engine rules:
- **Concurrent hold limit:** a customer may have at most `max_concurrent_holds_per_customer` active holds.
- **Session rate limit with resume:** creating a hold is rate-limited per customer, per IP and per phone. If the customer already has an active hold for the same package, date and slot, return that hold (resume) instead of rejecting or creating a duplicate. Rate limiting counts new holds only.
- **Idempotency:** `POST /bookings` requires an `Idempotency-Key` header. Same key and same body returns the original response. Same key and different body returns `422 IDEMPOTENCY_MISMATCH`.
- **Edit / reschedule (customer):** allowed until `customer_edit_cutoff_hours` before start. Changes to date, slot, guests and add-ons. Re-price with the same function, re-check capacity atomically **excluding this booking's own consumption**, compute the delta against what was paid. Delta greater than zero creates an `adjustment` payment. Delta less than zero creates a partial refund per policy. Everything is recorded in `audit_log` with before and after.
- **Move / rebook (admin):** like edit but with no cutoff, a required reason, and the option to waive the price difference. A moved, paid booking keeps its payment and ref. Customer is notified.
- **Cancel:** `cancel-quote` returns the refund the policy allows. Cancel applies it (customer: policy; admin: any amount with a reason). Releases consumption, updates the Stripe description, notifies.
- **Admin-created bookings** (phone or walk-in): same `createBooking()` path, same capacity checks. May be marked paid by cash, EFTPOS or bank transfer (a `manual` payment row), or left unpaid with an optional hold expiry of "none" (admin chooses explicitly).
- **Booking ref:** random, unambiguous, collision-checked.
- **Complete / no-show:** admin actions, audit-logged.

### 8.3 Payments (`modules/payments`)
- All Stripe access goes through one adapter with the same interface as a fake used in tests and local dev. The fake records every call so tests can assert on them.
- Use PaymentIntents with the Payment Element. Verify against current docs how Afterpay is enabled for NZ and NZD, and its minimum and maximum amounts. If the total is outside Afterpay's range, do not offer it and show why in the UI.
- **One active intent per booking.** Creating a payment first looks for an existing non-terminal intent and reuses or updates it. A booking that is already `paid` rejects new intents (`ALREADY_PAID`). Enforced by the partial unique index and by a transaction.
- Stripe calls carry idempotency keys derived from `(booking.id, attempt-kind)`.
- **Webhooks** (`POST /webhooks/stripe`, raw body, signature verified, replay tolerance enforced):
  - Insert into `stripe_events` first. If the `event_id` already exists, return 200 and do nothing.
  - Process inside a transaction. Handlers check current state before acting, so replays and out-of-order events are safe.
  - Handle at least: intent succeeded, intent failed, intent processing, intent canceled, charge refunded, charge dispute created (alert admin).
  - A failure inside processing records `error` on the event row and returns 500 so Stripe retries. Alert admin after repeated failures.
- **Description and metadata follow state.** The intent `description` is generated from the booking (`<Venue> <ref>: <package>, <date> <time>, <state>`) and updated at creation, on confirmation, on edit, and on cancel or refund. Metadata always carries `booking_ref`. It must never be left saying "Pending" after the payment succeeded.
- **Extra food at checkout** is part of the same intent total. Items with `charge_at: arrival` are never charged online.
- **Adjustments** (edit price increase) create a second intent of kind `adjustment`, linked to the booking, with its own idempotency.
- **Refunds:** full and partial, by policy or admin override, recorded in `refunds`, reflected in `refunded_cents` and `payment_status`. Refund amount can never exceed what was paid minus what was already refunded.
- **Manual payments** (cash, EFTPOS, bank transfer) are recorded as `manual` rows by an admin, audit-logged, and count toward `paid_cents`.
- A reconciliation script (`scripts/reconcile-payments.mjs`, dry-run by default) lists bookings whose `paid_cents` disagree with Stripe's records. It never changes data without `--apply`.

### 8.4 Customers and auth (`modules/customers`)
- **Auth adapter interface:** `verifyToken(idToken) -> { uid, email, role }`. Implementations: Firebase (production) and Dev (local and tests only). The server **refuses to boot** if the Dev adapter is selected while `NODE_ENV=production`. A test asserts this.
- Roles: `customer`, `staff`, `admin`, set via Firebase custom claims, never from request bodies. `staff` can view and operate bookings but cannot refund, delete or change settings. `admin` can do everything.
- Admin routes verify tokens with revocation checking.
- **Ownership checks on every customer resource.** A customer can only read or act on their own bookings. IDOR tests prove it for every customer route.
- Phone numbers are normalised to E.164 (NZ default +64). Reject invalid numbers at the boundary.
- **Privacy tools** (NZ Privacy Act 2020 mindset): admin can export everything held for a customer as JSON, correct their details, and anonymise them (replace personal fields, keep financial records and booking history without identity). Audit-logged. Configurable retention note in the runbook.

### 8.5 Notifications (`modules/notify`)
- **Outbox pattern.** Business events insert outbox rows with a `dedupe_key` like `booking:<id>:confirmation`. A duplicate key is silently ignored, so no duplicate SMS or email ever sends.
- The worker sends with `FOR UPDATE SKIP LOCKED`, retries with exponential backoff and a maximum attempts cap, stores the provider message id, and records the last error. **A notification failure never blocks or rolls back a booking.**
- Channels: SMS via a Twilio adapter, email via a Nodemailer adapter (SMTP from env), plus a fake adapter for tests and dev. All three share an interface.
- Templates come from the venue config with merge fields (`{{name}}`, `{{ref}}`, `{{date}}`, `{{time}}`, `{{package}}`, `{{total}}`, `{{manage_url}}`). Unknown merge fields fail validation at boot.
- Events: booking confirmed, payment failed, edited, moved, cancelled and refunded, reminder (configurable hours before), late-payment auto-refund, and admin alerts (webhook failures, disputes, backup failures).
- SMS content is transactional only. Include the venue name. Handle Twilio status callbacks (signature-validated) to record delivery state.
- Never put full payment details or anything sensitive in a message body.

### 8.6 Admin (`modules/admin` + `web/admin`)
Built for the Rebound demo: it must feel like a finished product.
- **Today overview:** bookings today, guests expected, revenue taken today, next 7 days summary, held and unpaid bookings needing attention, a per-slot capacity strip for today.
- **Bookings table:** server-side sorting, filtering (state, payment status, package, date range, source) and search (name, email, phone, ref), pagination, CSV export. Filters persist in the URL.
- **Booking detail:** all fields, items, payments and refunds, full audit timeline, and actions: edit, move, cancel with refund choice, resend confirmation, add note, mark complete or no-show, record manual payment. Every action asks for confirmation and a reason where it is destructive.
- **Create booking** on behalf of a customer (phone and walk-in), going through `createBooking()`.
- **Blocks:** closure and private-event blocks per resource or whole venue, with a visible calendar.
- **Customers:** list, search, detail, history, export, anonymise.
- **Reports** (all printable, mobile-friendly, CSV where useful):
  - **Daily run sheet:** by slot, with guest counts, adults and children, packages, notes, dietary flags, and "collect on arrival" amounts.
  - **Food prep report:** aggregated by date, slot, add-on and variant via `SUM(quantity)` over `booking_items`. A booking is "malformed" only if its package has `requires_food_choice: true` and has no food rows. A package that does not require food choice with no rows is valid.
  - **Revenue summary:** by day, week, month and package, with refunds and GST component if registered.
- **Audit log viewer** (admin only), filterable by actor, entity and date range.
- Staff will use phones and tablets at the venue: admin UI is responsive, touch-friendly and readable at arm's length.

### 8.7 Ops (`modules/ops`, `scripts/`)
- `GET /health` runs `SELECT 1`. It returns `ok` with 200, or 503 with the body `unavailable`. Nothing else is exposed (no versions, no details). An uptime monitor will check the keyword `ok`.
- `GET /ready` (internal-only via config allowlist) additionally verifies migrations are current.
- Structured JSON logging (`pino`), one request-id per request, PII redaction (emails, phones, tokens, Authorization headers). Errors logged with stack; clients get the standard envelope only.
- **Backups:** `scripts/backup.sh` does a nightly `pg_dump`, encrypts it (age or gpg, key from env), uploads it to S3-compatible storage (Backblaze B2 via rclone), applies retention (7 daily, 4 weekly, 6 monthly), and pings a configurable status URL on success and failure. **`scripts/restore-test.sh`** restores the latest backup into a throwaway database and runs sanity queries (row counts, latest booking, foreign key integrity). The runbook says to run it every two months.
- **Deploy** (`scripts/deploy.sh`, `scripts/rollback.sh`; written and syntax-checked but NEVER executed by you): git-tag based releases in `/srv/<slug>/releases/<tag>` with a `current` symlink and `shared/.env`. Steps: pre-deploy DB backup, `npm ci --omit=dev`, run migrations, switch the symlink, PM2 reload, health check, automatic rollback to the previous release if the health check fails. A `--dry-run` flag prints every step without doing it.
- **Per-venue isolation on the host** (document in the runbook): one Linux user, one database, one DB role and one `.env` per venue. Never shared between venues.
- **Bundle:** `scripts/bundle.mjs --venue=<slug>` produces a deployable tarball containing core plus ONLY that venue's folder, no other venue's config or theme, no reference folder, no tests. A test asserts a bundle for one venue contains no other slug.
- PM2 `ecosystem.config.cjs` defines `web` and `worker` apps for a venue.

### 8.8 Import (`modules/import`)
- `scripts/import-bookings.mjs --file=<csv> --map=<mapping.json> [--apply]`. Dry-run is the default and prints what would be created, what would be skipped and why, and every validation error with its row number.
- Imported bookings go through `createBooking()` with `source: 'import'`, so they consume capacity and cannot double-book. Conflicts are reported, never forced.
- Imported historical payments are recorded as `manual` rows flagged as imported, with no Stripe calls and no notifications sent. Idempotent: re-running the same file creates nothing new (match on an external reference column).
- Provide a documented mapping format and a sample CSV with fake data.

---

## 9. Production bugs and required behaviour (each needs the named regression test)

These all happened at WWW. Core must make each one impossible, and each test must fail if the protection is removed.

| # | What went wrong | Required behaviour in core | Regression test (exact name) |
|---|---|---|---|
| 1 | An admin-created booking did not block the slot, so it was double-booked | Admin, phone and import bookings use the same `createBooking()` and the same capacity check. No other insert path exists. | `admin-booking-blocks-slot` |
| 2 | Two customers booked the same slot | Capacity enforced in one transaction with advisory locks, plus the exclusion constraint for exclusive resources | `no-double-booking-under-concurrency` (50 parallel requests for the last unit: exactly the available number succeed, the rest get 409) |
| 3 | Orphaned slot locks blocked real customers | Every hold expires. Lazy expiry in the write path. Sweeper in the worker. Availability ignores expired holds. Release on failure, cancel and abandon. | `orphaned-hold-never-blocks` (expire a hold without running the sweeper, a new customer can still book) |
| 4 | A potential double-charge | One active intent per booking. Webhook dedupe by event id. Idempotency keys on every Stripe call. Paid bookings reject new intents. | `no-double-charge-webhook-replay` (same event 5 times), `no-double-charge-concurrent-pay` (10 parallel pay calls, one intent), `paid-booking-rejects-new-intent` |
| 5 | Payment description stuck on "Pending" after payment | Description and metadata regenerated from booking state at every transition | `payment-description-follows-state` |
| 6 | Session rate limiting locked out real customers mid-booking | Rate limit counts new holds only. An identical active hold is resumed, not rejected. | `session-rate-limit-resumes-not-rejects` |
| 7 | Hold timer and payment timer showed different countdowns | The API returns one `expires_at` plus `server_now`. One shared countdown module on every screen, with clock-skew correction. | `timer-single-source` (API contract: every endpoint returning a hold returns the identical `expires_at`; unit test of the countdown module with simulated clock skew) |
| 8 | Whole-venue bookings with no food choice were flagged "malformed" in the food prep report | Validity is driven by the package's `requires_food_choice`, not by null checks | `whole-venue-null-food-not-malformed` |
| 9 | Multi-flavour pizza orders broke food-prep totals | One `booking_items` row per variant. Split selections must sum exactly to the quantity. Reports use `SUM(quantity)`. | `multi-flavour-rows-aggregate`, `split-must-sum` |
| 10 | Extra food was charged on arrival, not at checkout | `charge_at: checkout` by default and included in the intent. `arrival` lines are never charged online and appear as "collect on arrival". | `extra-food-charged-at-checkout`, `arrival-lines-not-charged-online` |
| 11 | Customers wanted Afterpay | Afterpay offered only when enabled in config and the total is within its limits, with a graceful fallback to card | `afterpay-offered-only-when-eligible` |
| 12 | Two customers needed rebooking, with no tool for it | Admin move flow keeps the ref and payment, supports waiving the difference, notifies the customer | `move-booking-keeps-payment-and-ref` |
| 13 | No way to edit a booking | Edit with delta charge or partial refund, capacity re-check excluding self, audit trail | `edit-price-delta-charges-and-refunds`, `edit-excludes-own-consumption` |
| 14 | Non-hour slots (1h30) mishandled | Time-range overlap everywhere. Display strings derive from start and end. | `overlapping-durations-block-correctly` |
| 15 | Whole Venue Hire rules (flat price, Sun to Tue evenings, 1 to 300 guests) | Exclusive consumption, day and window rules, guest limits all enforced server-side | `exclusive-package-blocks-everything`, `package-availability-window-enforced` |
| 16 | The children input changed to a text box | Server validates guest counts regardless of widget: integers only, children not above total, within min and max | `guest-counts-validated` |
| 17 | Hardware failure forced an emergency migration | No hard-coded hosts or IPs. Encrypted off-site backups with a tested restore. Runbook includes a "rebuild from nothing" checklist. | `no-hardcoded-hosts` (grep), plus `scripts/restore-test.sh` |
| 18 | Live server had no version control, so edits were unrecoverable | Tag-based releases, symlink switch, auto-rollback | `deploy-dry-run-prints-all-steps` |
| 19 | A payment arrived after the hold had expired | Late-payment path: re-check capacity, confirm or auto-refund, notify, alert admin | `late-payment-confirms-or-refunds` |
| 20 | NZ daylight saving would shift slot times | All local-time handling in `time.js`, tested across both NZ DST transitions (last Sunday in September, first Sunday in April) | `dst-boundaries-nz` |

Also required regression tests: `ownership-idor-all-customer-routes`, `illegal-state-transitions-rejected` (table-driven), `pricing-snapshot-immune-to-config-change`, `refund-never-exceeds-paid`, `outbox-dedupe-no-duplicate-sends`, `dev-auth-refuses-production-boot`, `bundle-contains-no-other-venue`, `no-venue-names-in-core`, `all-inserts-go-through-createBooking`.

---

## 10. Security specification

**Pipeline, in this order, on every route:** request-id, security headers, body-size limit, rate limit, auth, input validation, handler. The router factory refuses to register a route without a declared auth requirement (`public`, `customer`, `staff`, `admin`, or `signed-webhook`).

- **Validation:** zod schemas for every body, query and param. Unknown fields rejected. Strings length-capped. Content-type enforced.
- **Rate limit tiers** (Postgres-backed): global per IP, auth attempts, hold creation, payment calls, admin (looser), password-reset-style endpoints. Configurable in env, with sensible defaults in code.
- **Auth:** Firebase ID token verification server-side. Roles only from verified claims. Admin tokens checked for revocation. Ownership checks on every customer resource. No role, user id or price accepted from the client.
- **Webhooks:** Stripe raw-body signature verification with tolerance, event dedupe. Twilio request-signature validation on status callbacks. Reject unsigned requests with 400 and log without the body.
- **Headers:** `helmet` with a strict CSP (allow only self, Stripe, and the pinned Firebase CDN origins), `frame-ancestors 'none'`, HSTS, no sniff, referrer policy, permissions policy. CORS allowlist from `venue.domains` only. If cookies are ever used: `httpOnly`, `secure`, `sameSite=lax` or stricter, plus CSRF protection. Prefer Bearer tokens in headers.
- **Secrets:** env only. Validated at boot with a clear error listing missing variable names (never values). `.env` in `.gitignore` from the first commit. A pre-commit style check (`scripts/check.mjs`) fails if a likely secret pattern is staged.
- **Errors:** one error envelope `{ "error": { "code", "message", "request_id", "details"? } }` with stable codes. No stack traces, SQL or internal names to clients.
- **Logging:** never log tokens, full emails, phone numbers, card or intent secrets. Redaction is tested.
- **SQL:** parameterised only; the grep test enforces it.
- **DB:** least-privilege app role. Audit table append-only at the permission level.
- **Audit log:** every admin action, every refund, every manual payment, every role-sensitive read (customer export) with actor, before and after, IP, request-id.
- **Abuse:** honeypot field on the public booking form. A pluggable bot-check hook (for example Cloudflare Turnstile) exists but is off by default.
- **Dependencies:** lockfile committed, `npm audit --omit=dev` runs in `check.mjs`, dependency list documented in `DECISIONS.md`.
- **Frontend:** no inline scripts (CSP), escape all dynamic text, no `innerHTML` with unescaped data, `rel=noopener` on external links.
- **Privacy:** collect only what bookings need. Customer export and anonymise tools exist. Backups are encrypted before leaving the host.
- **Self-review:** in Phase 10, re-read all handlers against this section as a checklist and fix every gap before finishing. List what you checked in the final report.

---

## 11. Frontend

**General:** no build step. Mobile-first. WCAG 2.1 AA: full keyboard use, visible focus, proper labels, error messages linked to fields, `aria-live` for status (the timer announces at 5 minutes, 1 minute and expiry, not every second), `prefers-reduced-motion` respected, 4.5:1 text contrast minimum. Every string comes from the theme `strings.json` with core defaults, never hard-coded in markup.

**Customer flow**
1. Package choice (cards from public config).
2. Date and slot picker. Month calendar showing which days have availability, then slots for the chosen day. Availability comes from the server. Show "x spots left" only if config enables it.
3. Guests and add-ons. Adults and children inputs per config. Add-ons with variants. For `split_across_variants`, a clear split UI that shows the running total against the required quantity and blocks continuing until they match.
4. Details and sign-in (Firebase). Phone captured and validated.
5. Review with the server-quoted price. Lines itemised. GST shown only if registered. "Collect on arrival" items listed separately.
6. Pay: Payment Element, with Afterpay shown when eligible. **One countdown component** (`web/countdown.js`) driven by `expires_at` and `server_now`, used on every screen that has a hold. If it expires, explain what happened and offer to restart with the same selections.
7. Confirmation: ref, summary, add-to-calendar (`.ics`), manage link.
8. My bookings: list, detail, edit (within cutoff, showing the price difference before confirming), cancel (showing the refund before confirming).

**Admin UI:** section 8.6. Neutral fixed styling with only the brand accent colour from the theme, so support is consistent across venues. Keyboard-friendly tables, sticky headers, responsive.

### 11.1 Two halves: shared flow, bespoke site

- **Booking flow (shared, themed).** The steps above, the same structure for every venue, because people expect checkout to work the same way. It is skinned by the theme (tokens, fonts, motion, imagery, copy) and must feel like part of the venue's site, not a bolted-on widget.
- **Site (bespoke per venue).** `venues/<slug>/site/` holds the venue's own pages: home, packages, gallery, parties or experiences, FAQ, contact, plus anything the brand needs. Layout, composition, typography and interaction are designed fresh for each venue. Core serves `site/` as static files and exposes small read-only helpers (`/api/public/packages`, `/api/public/availability-summary`) so the site can show live prices and "next available" without duplicating logic. Every "Book" button deep-links into the shared flow with the package preselected.

### 11.2 Design direction (before any venue UI is written)

Use the `frontend-design` skill if it is available. For each venue:
1. Research the brand: existing site, socials, logo, photos, the audience (parents booking for kids? teens? corporate groups?).
2. Propose **three clearly different directions** in `venues/<slug>/DESIGN.md`. Each one names a concept in one line ("arcade cabinet at night", "Sunday-morning picture book", "bold sports poster"), then gives the type pairing, a palette with hex values, layout approach, motion personality, signature interaction, and imagery treatment. Directions must differ in layout and motion, not just colour.
3. Stop and wait for Kenan to pick one (or mix). Record the choice in `DESIGN.md`.
4. Build only from the chosen direction.

**Anti-sameness rules (enforced in review and partly by `scripts/check.mjs`):**
- A new venue may not reuse another venue's display font, palette, hero composition or signature interaction. `check.mjs` compares `theme.json` font families and primary palette across venues and fails on a duplicate display font or a near-identical primary colour (deltaE below 10).
- Banned defaults unless the chosen direction explicitly justifies them: purple-to-blue gradients, Inter/Roboto/Arial as the display font, centred hero with three identical feature cards underneath, generic stock-photo people, glassmorphism on everything, emoji as icons, "Unlock / Elevate / Seamless" copy.
- Copy is written for that venue's real customers in its own voice, from the interview, never lorem ipsum or generic marketing filler.

### 11.3 Interaction is the main goal

The site and the flow must feel alive and rewarding to use. Every interactive element responds. Required, for every venue, expressed in that venue's own motion personality:

- **Buttons and controls:** distinct hover, press (physical squash or depth change), focus and disabled states. Primary actions have a satisfying press. Loading buttons show progress in place and never let a double submit through.
- **Pictures:** real venue photos, never stock. A gallery with a lightbox, swipe on mobile and keyboard arrows on desktop. Package cards show an image that responds on hover or tap (subtle zoom, tilt or reveal). Images are lazy-loaded with a blurred or tinted placeholder, served at the right size (`srcset`, WebP/AVIF), with no layout shift.
- **Descriptions:** package cards expand to show what's included, durations, guest limits and food, without leaving the page. FAQs as accessible accordions. Tooltips or popovers for the small print.
- **Loading:** a branded first-load screen (logo moment or mascot) only while the page actually needs it, capped at 1.2s, skipped on repeat visits within the session. Skeleton screens shaped like the real content for every async fetch (calendar, slots, prices). Never a bare spinner on a blank page.
- **Booking flow feel:**
  - A step progress indicator that animates between steps.
  - Days on the calendar fill in as availability loads. Selecting a slot gives instant feedback.
  - The price total ticks up or down live as guests and add-ons change, showing the server's quote with a short debounce.
  - The food split UI fills visually toward the required count.
  - The countdown is calm until the last 2 minutes, then gently draws attention (never panic-red flashing).
  - The confirmation screen has a celebration moment that fits the brand (confetti, mascot, stamp), then the details.
- **Page feel:** smooth page and section transitions, scroll-reveal for content sections (once, not on every scroll), a sticky "Book now" on mobile once the hero scrolls away, and at least one **signature interaction** unique to the venue (for example a trampoline-bounce scroll effect, a ball-pit cursor trail, a spinning party wheel to pick a package).
- **Feedback everywhere:** inline validation as the user types (kind, specific messages), toast or inline confirmations for saves, friendly empty and error states with a way forward and on-brand illustration or copy.

**Guardrails on interaction:**
- `prefers-reduced-motion`: every animation has a reduced or static version. Content never depends on animation to be visible.
- Performance budget per page on a mid-range phone over 4G: LCP under 2.5s, CLS under 0.1, INP under 200ms, total JS under 150KB gzip excluding Stripe and Firebase. Animate only `transform` and `opacity`. Use CSS and the Web Animations API, with no animation library unless `DECISIONS.md` justifies it.
- Accessibility stays AA: everything works by keyboard, focus is visible, motion is never the only cue, and the lightbox and accordions use correct ARIA.
- Motion never delays a task. A user who knows what they want can book without waiting on an animation.

### 11.4 Theme and site files

- **Theme** (`venues/<slug>/theme/`): `tokens.css` (colour, radius, shadow, spacing, font stacks, plus motion tokens: durations, easings, press depth), `theme.json` (name, fonts, logo, slot declarations, motion personality), `strings.json` (all flow copy), optional `overrides.css`, `assets/`. The flow's slots are `header`, `hero`, `footer`, `step-art` (illustration per step), `loading` (first-load screen) and `celebration` (confirmation moment).
- `core/web/base.css` consumes tokens only. No colour, radius or duration literal outside tokens (a test greps `base.css` for hex colours and raw `ms` values).
- **Site** (`venues/<slug>/site/`): plain HTML, CSS and ES modules, no build step. It may import small shared helpers from `core/web/ui/` (lightbox, accordion, toast, skeleton, reveal-on-scroll, price ticker), all accessible and unstyled except through tokens. The site styles them its own way.
- **Reference themes:** `venues/wonderworld` uses **`clay`** (claymorphism as at WWW: very large radii, soft layered shadows with a light inner highlight and a darker outer shadow, pastel palette, chunky tactile buttons with a squash on press) and gets a site in that direction. `venues/rebound` gets its own direction through 11.2 when Rebound has a brand. Until then it uses **`plain`** with a minimal placeholder site. Never copy WWW's look.
- `scripts/theme-contrast.mjs` computes WCAG contrast for every foreground and background token pair and fails below 4.5:1 (3:1 for large text tokens).

### 11.5 Look at it before calling it done

Use the `webapp-testing` skill or Playwright directly. For every venue page and every flow step:
- Screenshot at 390px, 768px and 1440px, and check them yourself against the chosen `DESIGN.md` direction. Fix anything that looks generic, cramped, misaligned or off-brand.
- Interaction tests: hover and press states change, the lightbox opens and closes by keyboard, accordions toggle with ARIA updating, skeletons appear and then resolve, the price ticker matches the server quote, the reduced-motion run shows no animation, and the sticky mobile CTA appears after the hero.
- Run Lighthouse or an equivalent against the performance budget, and record the numbers in `STATUS.md`.

---

## 12. Testing strategy

- Run with `npm test` (`node --test`). Integration tests use a real Postgres from `TEST_DATABASE_URL` (docker-compose provides it). No in-memory fake DB: advisory locks, exclusion constraints and time ranges must be tested for real.
- Each integration test file gets a clean schema (create a unique schema or truncate in a fixed order). Tests run in parallel safely.
- A controllable clock (`now()` injected through `time.js`) lets tests fast-forward hold expiry, reminders and refund windows without sleeping.
- Concurrency tests use real parallel requests against an ephemeral server.
- Stripe, Twilio, email and auth all use their fakes. Fakes record calls and can be told to fail, delay or replay.
- `scripts/check.mjs` (run by `npm run check`) executes in order: syntax check of every file, the grep-based rule tests, config validation of every venue, theme contrast, `npm audit --omit=dev`, the full test suite. It must pass end to end.
- Seed data (`scripts/seed.mjs`) creates fake customers and bookings for demos: enough to make the admin dashboard look alive, clearly fake, and impossible to run when `NODE_ENV=production`.

---

## 13. Phases and gates

Do them in order. Commit after each. Update `STATUS.md` after each.

**Phase 0: Orient and specify.** Read `reference/` if present. Write `SPEC.md` (requirements restated and numbered), `ARCHITECTURE.md` (modules, events, data flow, request pipeline), `DECISIONS.md` (every divergence and assumption), `STATUS.md` (checklist of all phases). *Gate: all four exist and cover every section of this brief.*

**Phase 1: Foundation.** Repo, `package.json`, `docker-compose.yml`, `.env.example`, `.gitignore`, config loader and schema, DB layer, migration runner and `0001_init.sql` (every table in section 6), `time.js`, `money.js`, errors, logging with redaction, router factory with the full pipeline, auth adapters (Firebase and Dev, with the production guard), `/health`, `server.js`, `worker.js` skeletons. *Gate: boots against local Postgres, `/health` returns `ok`, config validation tests, pipeline tests, `dev-auth-refuses-production-boot`.*

**Phase 2: Catalogue and pricing.** Config capabilities from section 7, pricing function, availability rules. *Gate: full table-driven pricing and availability tests, `pricing-snapshot-immune-to-config-change` groundwork.*

**Phase 3: Booking engine.** `createBooking()`, capacity with locks, holds, lazy expiry, sweeper, state machine, idempotency, rate limit with resume, admin-create path. *Gate: bugs 1, 2, 3, 6, 14, 15, 16, 20 regression tests pass, plus the concurrency test run 50 times in a loop without a single flake.*

**Phase 4: Payments.** Adapter and fake, intents, webhooks, refunds, adjustments, Afterpay eligibility, late-payment path, descriptions. *Gate: bugs 4, 5, 10, 11, 19 tests pass, plus `refund-never-exceeds-paid`.*

**Phase 5: Notifications.** Outbox, adapters and fakes, templates and boot validation, reminders, status callbacks. *Gate: `outbox-dedupe-no-duplicate-sends`, retry and failure tests, "notification failure never blocks booking" test.*

**Phase 6: Edit, move, cancel.** Customer and admin flows, refund policy, audit. *Gate: bugs 12, 13 tests pass, edit and cancel quotes tested, audit rows asserted.*

**Phase 7: Admin API and UI.** Everything in section 8.6, including reports. *Gate: bugs 8, 9 tests pass, reports tested against seeded data, role tests (staff versus admin), `ownership-idor-all-customer-routes`.*

**Phase 8: Customer UI, interaction and sites.** The flow and every interaction requirement in section 11, the countdown module, shared `core/web/ui/` helpers, the theme system, `clay` and `plain`, the contrast script, the anti-sameness check, and the Wonder World site from its `DESIGN.md` direction (write three directions and stop for Kenan's pick first). *Gate: bug 7 tests pass, contrast and sameness checks pass, a headless smoke test walks the whole booking flow against fakes, the section 11.5 screenshot and interaction tests pass, and the performance budget is met and recorded.*

**Phase 9: Ops, import, tooling.** Backups, restore test, deploy and rollback scripts, bundle, venue scaffold, CSV import, runbook, onboarding doc. *Gate: bugs 17, 18 tests pass, `bundle-contains-no-other-venue`, import dry-run test, scripts pass syntax checks.*

**Phase 10: Hardening and handover.** Security self-review against section 10, fill every gap. Complete the regression suite from section 9. Write `RUNBOOK.md`, `ONBOARDING.md`, root `CLAUDE.md`. Run `npm run check`. *Gate: `npm run check` is green from a clean checkout.*

---

## 14. Documents to write

- **`SPEC.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `STATUS.md`:** Phase 0.
- **`RUNBOOK.md`:** deploy, rollback, restore drill (every two months), rebuild-from-nothing checklist, rotating secrets, handling a Stripe webhook outage, handling a stuck hold, how to read the audit log, how to add a monitor (health keyword `ok`), per-venue host isolation.
- **`ONBOARDING.md`:** new venue checklist. Interview questions (packages, prices, slots, capacity, add-ons, policies, tax status, messaging tone), scaffold command, fill config, design direction (three options, Kenan picks), build theme and bespoke site, screenshot and interaction checks, seed and demo, contrast check, bundle, deploy, monitors, backup test, handover.
- **Root `CLAUDE.md`:** rules for future sessions: the hard rules from section 2, how to run tests, "never put venue logic in core", "money paths need tests", "back up before editing any live file", "work in a repo and deploy via releases, never edit a live server by hand".
- **Per-module `CLAUDE.md`:** as in section 5.

---

## 15. Appendix: decisions already made (do not ask, record in DECISIONS.md and proceed)

- Single-tenant per deployment; no `venue_id` columns.
- Hold length 15 minutes; one processing extension of 10 minutes; at most 2 concurrent holds per customer.
- Customer accounts via Firebase (email and password, optionally Google). Guest checkout is out of scope for v1.
- Currency NZD; timezone from config (default `Pacific/Auckland`); GST-inclusive pricing by default.
- Default refund policy: 100% at 7 days or more before, 50% at 2 to 7 days, 0% under 2 days. Admin can override any refund with a reason.
- Reminder SMS 24 hours before.
- Booking ref: 6 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`.
- Row-level optimistic locking via `bookings.version` on every update.
- Logging via `pino` to stdout (PM2 captures it).
- No deposits in v1 (schema leaves room).

---

## 16. Final report (your last message, nothing after it)

Keep it factual and short. Include:
1. **Status:** each phase and its gate result (pass / fail / partial).
2. **How to run it:** the exact commands from a clean checkout to a working local demo with seeded data.
3. **Test results:** counts, plus confirmation that the 50-run concurrency loop passed.
4. **Verified against real services:** what was actually checked against real Stripe, Twilio or Firebase test environments, and what was only checked against fakes.
5. **Stubs and `TODO(verify)` items:** every one, with file paths.
6. **Divergences from this brief and from `reference/www`**, pointing at `DECISIONS.md`.
7. **Security self-review:** which section 10 items you checked and any residual risk.
8. **Decisions I need from the owner:** only genuine open questions (for example real WWW prices still marked TODO).

Do not claim anything works that you did not run.
