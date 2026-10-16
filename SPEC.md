# SPEC.md: Booking Core

Requirements restated and numbered from `BUILD.md`. This is the checklist against which Phase 10's `npm run check` and the regression suite are judged. Section numbers in brackets refer back to `BUILD.md`.

## 1. Mission and scope

- R1.1 Build a reusable, single-tenant booking platform deployable for a new venue via one config file (`venues/<slug>/venue.json`) and one theme/site folder, with zero changes to `core/`. [1]
- R1.2 v1 targets venue-style bookings (sessions, parties, hires: Wonder World Westgate, Rebound). The data model must not preclude appointment-style services (durations, buffers, staff-as-resources) even though no trade UI ships in v1. [1]
- R1.3 Three layers: core (`core/`, identical per venue), venue config (`venues/<slug>/venue.json`, data only), brand layer (`theme/` skins the shared flow, `site/` is bespoke marketing pages). [1]
- R1.4 Non-goals: multi-tenant SaaS, native mobile apps, marketing automation, card data handling (Stripe Payment Element only, cards never touch our servers). [1]

## 2. Hard rules (violation = failed build)

- R2.1 No venue-specific logic in `core/`. Enforced by a grep test across every slug in `venues/`. [2.1]
- R2.2 All money is integer cents (NZD). No floats near money. [2.2]
- R2.3 All time logic lives in `core/lib/time.js`. No other file does date arithmetic or raw `Date` offset math. Storage: `timestamptz` UTC + venue-local date/time. Timezone from config. [2.3]
- R2.4 Every booking is created through one function, `createBooking()`. No other code path inserts into `bookings` or `booking_consumption`. Enforced by grep test. [2.4]
- R2.5 No in-memory state assuming a single process. Rate limits, idempotency, holds, job locks all live in Postgres. [2.5]
- R2.6 Config validated at boot with a strict schema. Invalid config refuses to start, with a clear message. [2.6]
- R2.7 Existing bookings never change when config changes: each booking stores `pricing_snapshot` and `config_hash`. [2.7]
- R2.8 Webhooks are idempotent and signature-verified; every handler safe to run twice. [2.8]
- R2.9 No secrets in code, logs, fixtures or error messages. Env only, validated at boot. [2.9]
- R2.10 No hard-coded hostnames, IPs or domains. All env/config. Grep test for IPv4 literals. [2.10]
- R2.11 SQL parameterised only. Grep test against template-literal SQL interpolation. [2.11]
- R2.12 Server-side authority: client never decides price, availability, role, ownership or expiry. [2.12]

## 3. Stack and dependencies

- R3.1 Node.js (LTS), ESM, Express, PostgreSQL 16, target Ubuntu 24.04 + PM2 in production. [3]
- R3.2 Allowed deps: express, pg, firebase-admin, stripe, twilio, zod, helmet, luxon, nodemailer, pino. Anything else needs a `DECISIONS.md` entry. [3]
- R3.3 Tests: built-in `node:test` + built-in `fetch`. No test framework dependency. [3]
- R3.4 Migrations: numbered plain SQL files + a small runner (~60 lines). No ORM. [3]
- R3.5 Frontend: no build step. ES modules / web components / plain DOM, CSS custom properties. Stripe.js and Firebase web SDK from official CDNs, pinned versions. CSP allows exactly these. [3]
- R3.6 Jobs: separate `worker.js` PM2 app using `FOR UPDATE SKIP LOCKED`, safe to run more than one instance. [3]
- R3.7 Dev-only: playwright (devDependency) for screenshot/interaction tests, never shipped. [3]
- R3.8 Dev: `docker-compose.yml` with Postgres only; `.env.example` lists every variable with a comment. [3]

## 4. Repo layout

- R4.1 Repo matches the layout in BUILD.md section 4: root docs, `core/` (api, lib, modules/{booking,catalogue,payments,customers,notify,admin,ops,import}, web, db/migrations, worker.js, server.js), `venues/` (wonderworld, rebound, _template), optional `reference/`, `scripts/`, `tests/{unit,integration,regression,security,e2e}`. [4]

## 5. Architecture principles

- R5.1 Modules own their tables; no cross-module table writes; cross-module calls only through the target module's `index.js` exports. [5]
- R5.2 Modules communicate via a small in-process event bus backed by the outbox table where durability matters (e.g. `booking.held` → payments creates intent → `payment.succeeded` → booking confirms → `booking.confirmed` → notify queues). [5]
- R5.3 One API front door: request-id, security headers, body-size limit, rate limit, auth, validation, then handler — enforced by a router factory that refuses to register a route missing this pipeline. [5]
- R5.4 Per-venue layer is data only; venue logic must be expressed as config, extending the schema if needed. [5]
- R5.5 Each module has a `CLAUDE.md`: what it owns, what it exports, what it must never touch, invariants its tests protect. [5]

## 6. Domain model

- R6.1 Single deployment = single venue; no `venue_id` column anywhere. [6]
- R6.2 Tables: `schema_migrations`, `customers`, `bookings`, `booking_consumption`, `booking_items`, `blocks`, `payments`, `refunds`, `stripe_events`, `idempotency_keys`, `rate_limits`, `notifications_outbox`, `audit_log` — exact columns and constraints per the BUILD.md table in section 6. [6]
- R6.3 Money columns integer cents, `CHECK (>= 0)` unless noted. `timestamptz` for instants. `btree_gist` extension enabled. [6]
- R6.4 `booking_consumption` has a GiST index on `(resource_key, during)` and an `EXCLUDE USING gist` constraint for exclusive+active overlaps as defence in depth. [6]
- R6.5 `booking_items`: one row per add-on variant, never a delimited string. [6]
- R6.6 `payments`: partial unique index — at most one non-terminal `initial` payment per booking. [6]
- R6.7 `audit_log` is append-only at the DB permission level (app role: INSERT + SELECT only, no UPDATE/DELETE). [6]
- R6.8 Two DB roles: migration (owner, DDL) and app (least privilege, no DDL, no UPDATE/DELETE on `audit_log`). [6]
- R6.9 State machine: `bookings.state` ∈ {held, confirmed, completed, expired, cancelled, no_show} with the legal transition graph in section 6. `bookings.payment_status` ∈ {unpaid, processing, paid, partially_refunded, refunded, failed}. One function `transition(booking, event)` owns every change; illegal transitions throw `ILLEGAL_TRANSITION`; table-driven test covers every state/event pair. [6]

## 7. Venue config

- R7.1 `venue.json` validated by a strict zod schema in `core/lib/config.js`: unknown keys rejected, cross-references checked (every `consumes.resource` exists, every `addons` key exists, every window valid, durations positive). `config_hash` is a stable hash of parsed config. [7]
- R7.2 Schema and engine support pricing models `flat`, `per_guest`, `per_child_plus_adult` (with optional `minimum_total_cents`), add-ons priced per unit with variant deltas. [7]
- R7.3 Consumption: `per_guest`, fixed number, or `all` (exclusive, whole-venue); `resource: "*"` means every resource. [7]
- R7.4 Availability rules per package: days of week, time windows, explicit slot starts or interval, lead time, max advance, per-day overrides, admin-created closure blocks. [7]
- R7.5 Arbitrary durations with optional buffers before/after counted as consumption; slots of different lengths overlap correctly. [7]
- R7.6 Add-on selection modes: `single`, `split_across_variants` (must sum exactly); `charge_at`: `checkout` (default) or `arrival` (never charged online, shown on run sheet). [7]
- R7.7 Guest input: adults + children, min/max, `children_input` of `stepper` or `text` — server validation identical regardless of widget. [7]
- R7.8 Payment options `full` and `afterpay`; `deposit` reserved in schema but disabled/unbuilt in v1. [7]
- R7.9 Tax: GST-inclusive by default; if `gst_registered`, show GST component (15%) and GST number; if not, no tax lines. [7]
- R7.10 `scripts/venue-new.mjs --slug=foo` scaffolds `venues/foo` from `venues/_template` with every field commented, validated at the end. [7]

## 8. Modules

### 8.1 Catalogue and pricing
- R8.1.1 `getPublicConfig()`, `getPackage(key)`, `getAddon(key)` exported. [8.1]
- R8.1.2 `price(config, selection)` is one pure function returning `{ lines[], subtotal_cents, tax_cents, total_cents, charge_now_cents, collect_on_arrival_cents }`, used by quotes, checkout, edit, admin, import. Client never computes a price that matters. [8.1]
- R8.1.3 Table-driven unit tests: flat, per-guest, per-child-plus-adult, minimums, variant deltas, split selections, extra food at checkout, arrival-charged lines excluded from `charge_now_cents`, GST inclusive/exclusive, rounding (once per line, documented rule). [8.1]
- R8.1.4 `isSlotOfferable(config, package, localDate, localStart)` pure and separately tested. [8.1]

### 8.2 Booking engine
- R8.2.1 `createBooking(input, actor)` is the single entry point for web, admin and import. [8.2]
- R8.2.2 Validates input (zod), guest counts, package rules, lead time, max advance; re-prices server-side ignoring any client-sent price. [8.2]
- R8.2.3 One transaction: advisory xact locks keyed `(resource_key, local_date)` per consumed resource in sorted order (deadlock prevention); lazily deactivates expired holds; sums overlapping active consumption + blocks per resource via time-range overlap incl. buffers; capacity/exclusivity violation → rollback + `409 SLOT_UNAVAILABLE`; else inserts booking `held` + consumption rows + items + `pricing_snapshot`. [8.2]
- R8.2.4 Returns booking + `{ expires_at, server_now }`; `expires_at` is the single source of truth for every timer. [8.2]
- R8.2.5 Holds: `hold_expires_at` on every hold; availability/capacity queries ignore expired holds regardless of sweeper; worker sweeper expires stale holds, releases consumption, cancels open intents; holds released immediately on payment failure/cancellation/abandon; if payment `processing` at expiry, extend once by `processing_extension_minutes` only if capacity still held by this booking. [8.2]
- R8.2.6 Late payment: payment succeeding after hold expiry re-checks capacity in a transaction; confirm if free, else auto-refund in full, notify customer, alert admin. Never leave a customer charged without a booking. [8.2]
- R8.2.7 Concurrent hold limit per customer (`max_concurrent_holds_per_customer`). [8.2]
- R8.2.8 Hold creation rate-limited per customer/IP/phone; an existing active hold for the same package/date/slot is resumed, not rejected or duplicated; rate limiting counts new holds only. [8.2]
- R8.2.9 `POST /bookings` requires `Idempotency-Key`; same key+body → original response; same key+different body → `422 IDEMPOTENCY_MISMATCH`. [8.2]
- R8.2.10 Customer edit/reschedule: allowed until `customer_edit_cutoff_hours` before start; re-prices, re-checks capacity excluding own consumption, computes delta vs paid; positive delta → `adjustment` payment; negative → partial refund per policy; audit-logged before/after. [8.2]
- R8.2.11 Admin move/rebook: like edit, no cutoff, required reason, optional waive of price difference; keeps payment + ref; customer notified. [8.2]
- R8.2.12 Cancel: `cancel-quote` returns policy-allowed refund; cancel applies it (customer: policy; admin: any amount + reason); releases consumption, updates Stripe description, notifies. [8.2]
- R8.2.13 Admin-created bookings (phone/walk-in) use the same `createBooking()` path and capacity checks; may be marked paid via manual payment row, or left unpaid with admin-chosen hold expiry (incl. "none"). [8.2]
- R8.2.14 Booking ref: random from unambiguous alphabet, collision-checked. [8.2]
- R8.2.15 Complete/no-show: admin actions, audit-logged. [8.2]

### 8.3 Payments
- R8.3.1 All Stripe access through one adapter; a fake with the same interface is used in tests/dev and records every call. [8.3]
- R8.3.2 PaymentIntents + Payment Element; Afterpay enablement/eligibility/min-max verified against current docs (NZ/NZD); Afterpay hidden with reason if total is out of range. [8.3]
- R8.3.3 One active intent per booking: creating a payment reuses/updates an existing non-terminal intent; already-`paid` booking rejects new intents (`ALREADY_PAID`); enforced by partial unique index + transaction. [8.3]
- R8.3.4 Stripe calls carry idempotency keys derived from `(booking.id, attempt-kind)`. [8.3]
- R8.3.5 Webhooks (`POST /webhooks/stripe`, raw body, signature verified, replay-tolerant): insert into `stripe_events` first (dedupe on `event_id`); process in a transaction with current-state checks so replays/out-of-order events are safe; handle intent succeeded/failed/processing/canceled, charge refunded, charge dispute created (admin alert); processing failure records `error` and returns 500 for Stripe retry; admin alert after repeated failures. [8.3]
- R8.3.6 Intent `description`/metadata regenerated from booking state at creation, confirmation, edit, cancel/refund; metadata always carries `booking_ref`; never left stale (e.g. "Pending" after success). [8.3]
- R8.3.7 Extra food at checkout is part of the same intent total; `charge_at: arrival` items never charged online. [8.3]
- R8.3.8 Adjustments (edit price increase) create a second `adjustment`-kind intent linked to the booking with its own idempotency. [8.3]
- R8.3.9 Refunds: full/partial by policy or admin override, recorded in `refunds`, reflected in `refunded_cents`/`payment_status`; refund amount never exceeds paid-minus-already-refunded. [8.3]
- R8.3.10 Manual payments (cash/EFTPOS/bank transfer) recorded as `manual` rows by an admin, audit-logged, counted in `paid_cents`. [8.3]
- R8.3.11 `scripts/reconcile-payments.mjs` (dry-run default) lists `paid_cents` disagreements with Stripe; never changes data without `--apply`. [8.3]

### 8.4 Customers and auth
- R8.4.1 Auth adapter interface `verifyToken(idToken) -> { uid, email, role }`; Firebase (prod) and Dev (local/tests only) implementations; server refuses to boot if Dev adapter selected with `NODE_ENV=production` (tested). [8.4]
- R8.4.2 Roles `customer`/`staff`/`admin` from Firebase custom claims only, never request bodies; staff can view/operate bookings but not refund/delete/change settings; admin unrestricted. [8.4]
- R8.4.3 Admin routes verify tokens with revocation checking. [8.4]
- R8.4.4 Ownership checks on every customer resource; IDOR tests prove it for every customer route. [8.4]
- R8.4.5 Phone numbers normalised to E.164 (NZ default +64); invalid numbers rejected at the boundary. [8.4]
- R8.4.6 Privacy tools: admin can export everything held for a customer as JSON, correct details, and anonymise (replace personal fields, keep financial/booking history without identity); audit-logged; retention note in runbook. [8.4]

### 8.5 Notifications
- R8.5.1 Outbox pattern: business events insert rows with `dedupe_key` (e.g. `booking:<id>:confirmation`); duplicate key silently ignored — no duplicate sends. [8.5]
- R8.5.2 Worker sends with `FOR UPDATE SKIP LOCKED`, exponential backoff, max attempts cap, stores provider message id + last error; notification failure never blocks or rolls back a booking. [8.5]
- R8.5.3 Channels: Twilio SMS, Nodemailer email, fake adapter for tests/dev; shared interface. [8.5]
- R8.5.4 Templates from venue config with merge fields (`{{name}}`, `{{ref}}`, `{{date}}`, `{{time}}`, `{{package}}`, `{{total}}`, `{{manage_url}}`); unknown merge fields fail validation at boot. [8.5]
- R8.5.5 Events: confirmed, payment failed, edited, moved, cancelled, refunded, reminder (configurable hours before), late-payment auto-refund, admin alerts (webhook failures, disputes, backup failures). [8.5]
- R8.5.6 SMS transactional only, includes venue name; Twilio status callbacks signature-validated and recorded. [8.5]
- R8.5.7 Never put full payment details or sensitive data in a message body. [8.5]

### 8.6 Admin
- R8.6.1 Today overview: bookings today, guests expected, revenue today, next-7-days summary, held/unpaid needing attention, per-slot capacity strip. [8.6]
- R8.6.2 Bookings table: server-side sort/filter (state, payment status, package, date range, source)/search (name, email, phone, ref), pagination, CSV export, filters persisted in URL. [8.6]
- R8.6.3 Booking detail: all fields, items, payments, refunds, full audit timeline, actions (edit, move, cancel w/ refund choice, resend confirmation, add note, mark complete/no-show, record manual payment); destructive actions confirm + require a reason. [8.6]
- R8.6.4 Create booking on behalf of a customer via `createBooking()`. [8.6]
- R8.6.5 Blocks: closure/private-event blocks per resource or venue-wide, with a visible calendar. [8.6]
- R8.6.6 Customers: list, search, detail, history, export, anonymise. [8.6]
- R8.6.7 Reports: daily run sheet (by slot, guest counts, adults/children, packages, notes, dietary flags, collect-on-arrival amounts), food prep report (aggregated via `SUM(quantity)`, "malformed" only when `requires_food_choice: true` and no food rows), revenue summary (day/week/month/package, refunds, GST component). All printable, mobile-friendly, CSV where useful. [8.6]
- R8.6.8 Audit log viewer (admin only), filterable by actor/entity/date range. [8.6]
- R8.6.9 Admin UI responsive, touch-friendly, readable at arm's length (staff use phones/tablets). [8.6]

### 8.7 Ops
- R8.7.1 `GET /health`: `SELECT 1`; `ok` 200 or `unavailable` 503; nothing else exposed. [8.7]
- R8.7.2 `GET /ready` (internal-only, config allowlist): additionally verifies migrations current. [8.7]
- R8.7.3 Structured JSON logging (pino), one request-id per request, PII redaction (emails, phones, tokens, Authorization headers); errors logged with stack, clients get standard envelope only. [8.7]
- R8.7.4 `scripts/backup.sh`: nightly `pg_dump`, encrypted (age/gpg, key from env), uploaded to S3-compatible storage (Backblaze B2 via rclone), retention (7 daily/4 weekly/6 monthly), pings status URL on success/failure. `scripts/restore-test.sh`: restores latest backup into a throwaway DB, runs sanity queries (row counts, latest booking, FK integrity); runbook says run every two months. [8.7]
- R8.7.5 `scripts/deploy.sh`/`scripts/rollback.sh`: git-tag releases in `/srv/<slug>/releases/<tag>` + `current` symlink + `shared/.env`; steps: pre-deploy backup, `npm ci --omit=dev`, migrations, symlink switch, PM2 reload, health check, auto-rollback on failed health check; `--dry-run` prints every step without doing it. Written and syntax-checked but NEVER executed by the agent. [8.7]
- R8.7.6 Per-venue host isolation documented in runbook: one Linux user, one DB, one DB role, one `.env` per venue. [8.7]
- R8.7.7 `scripts/bundle.mjs --venue=<slug>` produces a deployable tarball with core + only that venue's folder, no other venue, no reference, no tests; tested. [8.7]
- R8.7.8 PM2 `ecosystem.config.cjs` defines `web` and `worker` apps per venue. [8.7]

### 8.8 Import
- R8.8.1 `scripts/import-bookings.mjs --file=<csv> --map=<mapping.json> [--apply]`; dry-run default prints what would be created/skipped/why and every validation error with row number. [8.8]
- R8.8.2 Imported bookings go through `createBooking()` with `source: 'import'`; consume capacity, cannot double-book; conflicts reported, never forced. [8.8]
- R8.8.3 Imported historical payments recorded as `manual` rows flagged imported, no Stripe calls, no notifications; idempotent re-run on external reference column. [8.8]
- R8.8.4 Documented mapping format + sample CSV with fake data. [8.8]

## 9. Production bugs — required regression tests

- R9.1–R9.20: each row of the BUILD.md section 9 table becomes the named regression test (`admin-booking-blocks-slot`, `no-double-booking-under-concurrency`, `orphaned-hold-never-blocks`, `no-double-charge-webhook-replay`, `no-double-charge-concurrent-pay`, `paid-booking-rejects-new-intent`, `payment-description-follows-state`, `session-rate-limit-resumes-not-rejects`, `timer-single-source`, `whole-venue-null-food-not-malformed`, `multi-flavour-rows-aggregate`, `split-must-sum`, `extra-food-charged-at-checkout`, `arrival-lines-not-charged-online`, `afterpay-offered-only-when-eligible`, `move-booking-keeps-payment-and-ref`, `edit-price-delta-charges-and-refunds`, `edit-excludes-own-consumption`, `overlapping-durations-block-correctly`, `exclusive-package-blocks-everything`, `package-availability-window-enforced`, `guest-counts-validated`, `no-hardcoded-hosts`, `scripts/restore-test.sh`, `deploy-dry-run-prints-all-steps`, `late-payment-confirms-or-refunds`, `dst-boundaries-nz`). [9]
- R9.21 Also required: `ownership-idor-all-customer-routes`, `illegal-state-transitions-rejected` (table-driven), `pricing-snapshot-immune-to-config-change`, `refund-never-exceeds-paid`, `outbox-dedupe-no-duplicate-sends`, `dev-auth-refuses-production-boot`, `bundle-contains-no-other-venue`, `no-venue-names-in-core`, `all-inserts-go-through-createBooking`. [9]

## 10. Security

- R10.1 Pipeline order on every route: request-id, security headers, body-size limit, rate limit, auth, input validation, handler; router factory refuses routes without a declared auth requirement (`public`/`customer`/`staff`/`admin`/`signed-webhook`). [10]
- R10.2 zod schemas for every body/query/param; unknown fields rejected; strings length-capped; content-type enforced. [10]
- R10.3 Postgres-backed rate-limit tiers: global per IP, auth attempts, hold creation, payment calls, admin (looser), password-reset-style endpoints; configurable via env with code defaults. [10]
- R10.4 Firebase ID token verification server-side; roles only from verified claims; admin tokens checked for revocation; ownership checks everywhere; no role/user id/price from client. [10]
- R10.5 Stripe raw-body signature verification + tolerance + event dedupe; Twilio request-signature validation on callbacks; unsigned requests rejected 400, logged without body. [10]
- R10.6 Helmet with strict CSP (self + Stripe + pinned Firebase CDN origins only), `frame-ancestors 'none'`, HSTS, no-sniff, referrer policy, permissions policy; CORS allowlist from `venue.domains` only; if cookies ever used: httpOnly/secure/sameSite + CSRF; prefer Bearer tokens. [10]
- R10.7 Secrets env-only, validated at boot listing missing variable names (never values); `.env` gitignored from first commit; `scripts/check.mjs` fails on staged secret-looking patterns. [10]
- R10.8 One error envelope `{ error: { code, message, request_id, details? } }`, stable codes, no stack/SQL/internal names to clients. [10]
- R10.9 Never log tokens, full emails, phones, card/intent secrets; redaction tested. [10]
- R10.10 SQL parameterised only, grep-enforced. [10]
- R10.11 DB least-privilege app role; audit table append-only at permission level. [10]
- R10.12 Audit log: every admin action, refund, manual payment, role-sensitive read (customer export), with actor/before/after/IP/request-id. [10]
- R10.13 Abuse: honeypot field on public booking form; pluggable bot-check hook (e.g. Turnstile), off by default. [10]
- R10.14 Lockfile committed; `npm audit --omit=dev` in `check.mjs`; dependency list documented in `DECISIONS.md`. [10]
- R10.15 Frontend: no inline scripts (CSP), escape all dynamic text, no `innerHTML` with unescaped data, `rel=noopener` on external links. [10]
- R10.16 Privacy: collect only what bookings need; export/anonymise tools exist; backups encrypted before leaving host. [10]
- R10.17 Phase 10 self-review: re-read all handlers against section 10 as a checklist, fix every gap, list what was checked in the final report. [10]

## 11. Frontend

- R11.1 No build step, mobile-first, WCAG 2.1 AA (keyboard, visible focus, labels, linked error messages, `aria-live` timer announcements at 5min/1min/expiry not every second, `prefers-reduced-motion`, 4.5:1 contrast). All strings from theme `strings.json` with core defaults, never hard-coded in markup. [11]
- R11.2 Customer flow: package choice → date/slot picker (server-driven availability, "x spots left" only if configured) → guests/add-ons (split UI with running total) → details + Firebase sign-in + phone validation → review (server-quoted, itemised, GST conditional, arrival items separate) → pay (Payment Element, Afterpay if eligible, single countdown component driven by `expires_at`/`server_now`, restart-with-same-selections on expiry) → confirmation (ref, summary, `.ics`, manage link) → my bookings (list/detail/edit within cutoff showing price diff/cancel showing refund). [11]
- R11.3 Admin UI per 8.6, neutral fixed styling + brand accent only, keyboard-friendly tables, sticky headers, responsive. [11]
- R11.4 Two halves: shared themed booking flow (same structure per venue, skinned by theme) and bespoke `site/` (home, packages, gallery, FAQ, contact, etc., served as static files + small read-only helper endpoints `/api/public/packages`, `/api/public/availability-summary`); every "Book" button deep-links into the flow with package preselected. [11.1]
- R11.5 Design direction: research brand, propose three clearly different directions in `venues/<slug>/DESIGN.md` (concept, type pairing, palette w/ hex, layout, motion personality, signature interaction, imagery treatment), differing in layout and motion not just colour; stop and wait for Kenan's pick before building venue UI. [11.2]
- R11.6 Anti-sameness: no venue reuses another's display font/palette/hero composition/signature interaction (`check.mjs` compares `theme.json` fonts + primary palette, fails on duplicate display font or ΔE<10 primary colour); banned defaults (purple-to-blue gradients, Inter/Roboto/Arial as display font, centred hero + 3 identical cards, generic stock photos, glassmorphism everywhere, emoji icons, "Unlock/Elevate/Seamless" copy) unless the direction explicitly justifies them; copy written in-voice, never lorem ipsum. [11.2]
- R11.7 Interaction requirements per venue (own motion personality): button/control states (hover/press/focus/disabled, loading-in-place, no double submit), real-photo gallery w/ lightbox (swipe + keyboard), hover/tap response on package images, lazy-loaded responsive images with placeholder and no layout shift, expanding package descriptions, accessible FAQ accordions, tooltips for small print, capped branded first-load screen (≤1.2s, skipped on repeat visits), skeleton screens shaped like real content, animated step progress indicator, calendar days filling in as availability loads, instant slot-selection feedback, live price ticker with short debounce, food split UI filling visually, calm-then-gentle countdown (never panic-red flashing), on-brand celebration moment at confirmation, smooth page/section transitions, scroll-reveal once per section, sticky mobile "Book now" once hero scrolls away, at least one signature interaction per venue, inline validation, toasts/inline confirmations, friendly empty/error states. [11.3]
- R11.8 Guardrails: every animation has a reduced/static version via `prefers-reduced-motion`; content never depends on animation to be visible; performance budget per page on mid-range phone/4G — LCP<2.5s, CLS<0.1, INP<200ms, total JS<150KB gzip excl. Stripe/Firebase; animate only `transform`/`opacity`; CSS + Web Animations API, no animation library without a `DECISIONS.md` justification; AA accessibility maintained; motion never delays a task. [11.3]
- R11.9 Theme files: `tokens.css` (colour/radius/shadow/spacing/font/motion tokens), `theme.json` (name/fonts/logo/slot declarations/motion personality), `strings.json` (all flow copy), optional `overrides.css`, `assets/`. Flow slots: `header`, `hero`, `footer`, `step-art`, `loading`, `celebration`. `core/web/base.css` consumes tokens only (grep test for hex colours / raw `ms` values). Site may import shared helpers from `core/web/ui/` (lightbox, accordion, toast, skeleton, reveal-on-scroll, price ticker), accessible and unstyled except via tokens. Reference themes: wonderworld = `clay` (claymorphism per description); rebound = `plain` placeholder until its own brand direction exists. Never copy WWW's look for a new venue. `scripts/theme-contrast.mjs` fails any token pair below 4.5:1 (3:1 large text). [11.4]
- R11.10 Look at it before calling it done: screenshots at 390/768/1440px per page/flow step checked against `DESIGN.md`; interaction tests (hover/press, lightbox keyboard, accordion ARIA, skeleton resolution, price ticker vs server quote, reduced-motion run, sticky mobile CTA); Lighthouse or equivalent against the performance budget, numbers recorded in `STATUS.md`. [11.5]

## 12. Testing strategy

- R12.1 `npm test` via `node --test`; integration tests use a real Postgres from `TEST_DATABASE_URL`; no in-memory fake DB (advisory locks, exclusion constraints, time ranges tested for real). [12]
- R12.2 Each integration test file gets a clean schema (unique schema or truncate in fixed order); tests run in parallel safely. [12]
- R12.3 Controllable clock injected through `time.js` lets tests fast-forward hold expiry/reminders/refund windows without sleeping. [12]
- R12.4 Concurrency tests use real parallel requests against an ephemeral server. [12]
- R12.5 Stripe/Twilio/email/auth all use fakes that record calls and can be told to fail/delay/replay. [12]
- R12.6 `scripts/check.mjs` (`npm run check`): syntax check, grep-based rule tests, config validation of every venue, theme contrast, `npm audit --omit=dev`, full test suite, in order, must pass end to end. [12]
- R12.7 `scripts/seed.mjs` creates fake demo data for the admin dashboard, clearly fake, refuses to run when `NODE_ENV=production`. [12]

## 13. Phases and gates

- R13.0–R13.10: the eleven phases and their gates exactly as listed in BUILD.md section 13 (tracked live in `STATUS.md`).

## 14. Documents

- R14.1 `SPEC.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `STATUS.md` (this phase).
- R14.2 `RUNBOOK.md`: deploy, rollback, restore drill cadence, rebuild-from-nothing checklist, secret rotation, Stripe webhook outage handling, stuck-hold handling, audit log reading, monitor setup (`ok` keyword), per-venue host isolation.
- R14.3 `ONBOARDING.md`: new venue checklist (interview, scaffold, config, design direction w/ Kenan's pick, theme + site build, screenshot/interaction checks, seed/demo, contrast check, bundle, deploy, monitors, backup test, handover).
- R14.4 Root `CLAUDE.md`: hard rules from section 2, how to run tests, "never put venue logic in core", "money paths need tests", "back up before editing any live file", "deploy via releases, never hand-edit a live server".
- R14.5 Per-module `CLAUDE.md` as described in section 5.

## 15. Decisions already made (do not re-litigate)

- Single-tenant per deployment, no `venue_id`.
- Hold length 15 min; one processing extension of 10 min; max 2 concurrent holds/customer.
- Customer accounts via Firebase (email+password, optionally Google); guest checkout out of scope for v1.
- Currency NZD; timezone from config (default `Pacific/Auckland`); GST-inclusive pricing by default.
- Default refund policy: 100% ≥7 days, 50% 2–7 days, 0% <2 days before start; admin can override with a reason.
- Reminder SMS 24h before.
- Booking ref: 6 chars from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`.
- Row-level optimistic locking via `bookings.version`.
- Logging via pino to stdout (PM2 captures it).
- No deposits in v1 (schema leaves room).

## 16. Final report

- R16.1 The last message of the build must cover: status per phase/gate, how to run it from clean checkout, test results (incl. 50-run concurrency loop confirmation), what was verified against real services vs fakes, stubs/`TODO(verify)` items with file paths, divergences from the brief, security self-review summary, and genuine open decisions needed from the owner.
