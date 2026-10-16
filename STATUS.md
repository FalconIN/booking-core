# STATUS.md: Booking Core build status

Source of truth for resuming this build in a fresh session. Read this first. Workflow note: by Kenan's instruction, after each phase's gate passes we commit, update this file, then stop and wait for "continue" before starting the next phase.

Environment: Windows dev machine, Postgres 16 native on `localhost:5432` (user `postgres`, dbs `booking_dev` / `booking_test`), no Docker dependency for dev/test. No `reference/www` present — building from `BUILD.md` alone (see `DECISIONS.md` D0.1).

---

## Phase 0: Orient and specify — **DONE**

- [x] Checked for `./reference/www/` — does not exist (D0.1).
- [x] `SPEC.md` written — requirements restated and numbered, covers BUILD.md sections 1–16.
- [x] `ARCHITECTURE.md` written — modules, events, data flow, request pipeline.
- [x] `DECISIONS.md` started — reference-absence note, environment divergences (D1.1–D1.3) recorded.
- [x] `STATUS.md` written (this file).
- [x] Gate check: all four exist and cover every section of BUILD.md — confirmed.
- [x] Commit `phase 0: specify`.

## Phase 1: Foundation — **DONE**

- [x] Repo scaffolding per BUILD.md §4 (directories: `core/{api,lib,modules/*,web,db/migrations}`, `venues/{wonderworld,rebound,_template}`, `scripts/`, `tests/{unit,integration,regression,security,e2e}`).
- [x] `package.json` (ESM, allowed deps only, `engines`, `npm run check`/`npm test` scripts).
- [x] `docker-compose.yml` (Postgres only; optional convenience, not a dependency — D1.1).
- [x] `.env.example` (every variable commented) + real `.env` created locally (Kenan provided the local Postgres password directly in chat against the usual preference; noted, not repeated — see DECISIONS.md D1.4).
- [x] `.gitignore` (`.env` from the first commit, `node_modules`, etc.).
- [x] `core/lib/config.js` — zod schema (venue.json + env) + loader + `config_hash`; empty-string env vars treated as unset.
- [x] `core/lib/db.js` — pg pool, `withTransaction`, `lockResourcesInOrder` (advisory locks), two-role awareness (app process only ever uses `DATABASE_URL`).
- [x] Migration runner (`core/db/migrate.js`, ~55 lines) + `0001_init.sql` (every table in BUILD.md §6, plus the exclusion constraint on `booking_consumption` and the partial-unique index on `payments`). Two Postgres roles provisioned (`scripts/setup-db-roles.mjs` sets `booking_app`'s password from `APP_DB_PASSWORD`) — verified least-privilege: app role's DDL and `audit_log` DELETE both rejected.
- [x] `core/lib/time.js` (Luxon-backed, controllable "now" via injectable clock), `core/lib/money.js` (integer cents, round-half-up documented), `core/lib/errors.js` (stable error envelope), `core/lib/log.js` (pino + redaction), `core/lib/ids.js` (booking ref alphabet, uuid ids).
- [x] Router factory (`core/api/router.js`) composing rate-limit → auth → validation → handler per route; throws synchronously if a route omits a valid auth tier. Global stages (request-id, helmet CSP, body-size limit, request logging) wired in `server.js`.
- [x] Auth adapters: Firebase (`firebase-admin`, revocation-checked) + Dev (base64 JSON, local/test only), picked by `AUTH_ADAPTER`; production guard enforced in `core/lib/config.js`'s env schema (not just the adapter itself).
- [x] `/health` (SELECT 1, "ok"/"unavailable", nothing else exposed), `/ready` (IP-allowlisted, checks migration status), `server.js`, `worker.js` (poll-loop skeleton, sweeper/outbox hooks stubbed for Phase 3/5).
- [x] `venues/wonderworld/venue.json` (only the one BUILD.md-given real fact — Whole Venue Hire flat $2,899 — everything else explicitly `todo`), `venues/rebound/venue.json` and `venues/_template/venue.json` (structural placeholders, heavily flagged — no real Rebound data exists yet).
- [x] Gate: boots against local Postgres (`booking_dev`), `/health` returns `ok` (verified via curl), config validation tests pass, pipeline tests pass (57/57, including a real Postgres-backed rate-limit test), `dev-auth-refuses-production-boot` passes (both at the env-schema level and the adapter-factory level). `npm run check` green.
- [x] Commit `phase 1: foundation`.

**Test counts:** 57 passed, 0 failed, across `tests/unit` (config, money, time, router) and `tests/integration` (full pipeline against real Postgres) and `tests/regression` (dev-auth-refuses-production-boot). No `tests/security` or `tests/e2e` yet (nothing to test there until later phases).

**Bug found and fixed during this phase (not left for Kenan to discover):** the rate-limit integration test's cleanup query matched the wrong string (`bucket LIKE 'pipelinetest:%'` when the actual stored bucket is `"<tier>:<identifier>"`, e.g. `global:pipelinetest:ratelimit`), so counts silently accumulated across every test run forever instead of resetting. Found by noticing the test failed only on the *second* run in a session; fixed the LIKE pattern and cleared the accumulated rows.

## Phase 2: Catalogue and pricing — **DONE**

- [x] Config capabilities per §7 fully supported in schema (done in Phase 1; re-verified against this phase's pricing/availability logic, no schema changes needed).
- [x] `price()` pure function (`core/modules/catalogue/price.js`) + table-driven tests: flat, per_guest, per_child_plus_adult, minimums, variant deltas, split selections (sum-must-match-exactly), extra-food-charged-at-checkout, arrival-lines-not-charged-online, GST inclusive/exclusive, GST computed once over the checkout subtotal (not per line).
- [x] `isSlotOfferable()` + `listSlotsForWeekday()` pure functions (`core/modules/catalogue/availability.js`) + tests: day/window matching, slot_interval alignment, non-hour durations (90 min) fitting the window, explicit_slots, per-day overrides (Friday/Saturday shape), lead_time_hours, max_advance_days.
- [x] `getPublicConfig()`/`getPackage()`/`getAddon()` (`core/modules/catalogue/index.js`) — strips resources/consumes, notification template bodies and the `todo` list from what's served to the customer app.
- [x] Gate: full pricing/availability test matrix green (32 new tests), `pricing-snapshot-immune-to-config-change` groundwork (price() purity test + config_hash-changes-when-price-changes test). Smoke-tested against the real `wonderworld` config (`whole_venue_hire`: $2,899 flat regardless of guest count, correctly offerable only Sun/Mon/Tue 17:00-21:00).
- [x] `npm run check` green: 91/91 tests.
- [x] Commit `phase 2: catalogue and pricing`.

**Decisions made this phase (see DECISIONS.md D3.8-D3.10):** GST on arrival-collected lines isn't computed in the online quote (venue handles that receipt in person); `split_across_variants` selections carry an explicit `selectionQuantity` target rather than deriving one from guest count; `getPublicConfig()`'s exact exclusion list.

## Phase 3: Booking engine — **DONE**

- [x] `core/modules/booking/state-machine.js` — `transition(state, event)`, table-driven, throws `ILLEGAL_TRANSITION` on anything not in the table.
- [x] `core/modules/booking/capacity.js` — `resolveConsumption()` (expands `*`/`all`/`per_guest`/fixed `consumes` entries, pure) and `assertCapacityAvailable()` (blocks table + overlap sum query, exclusive-beats-everything rule).
- [x] `core/modules/booking/holds.js` — `lazilyExpireHolds()` (inline in the write path), `sweepExpiredHolds()` (worker-callable, now wired into `worker.js`'s poll loop), `abandonHold()`.
- [x] `core/modules/customers/index.js` — `findOrCreateCustomerByAuthUid()` (web), `createWalkInCustomer()` (admin/import), minimal profile resolution so `createBooking` has a `customer_id` to insert against. Privacy tools (export/anonymise) deferred to the admin phase — see DECISIONS.md D3.11.
- [x] `core/modules/booking/index.js` — `createBooking(pool, ctx, input, actor)` (the single entry point: web/admin/import all call it, re-prices server-side, advisory-locks + lazily expires + checks capacity + inserts booking/consumption/items inside one transaction, retries on ref collision) and `requestHold(...)` (the web-only wrapper: Idempotency-Key handling, hold resume, per-customer/IP/phone rate limit with resume, max-concurrent-holds).
- [x] `core/modules/booking/CLAUDE.md` written.
- [x] Schema fix found and migrated: `bookings.created_by` / `blocks.created_by` / `refunds.created_by` / `audit_log.actor_id` were typed `uuid` in 0001, but a staff/admin actor's id is a Firebase uid (an arbitrary string, not a uuid) — surfaced the moment the admin-create path actually wrote one. Fixed via `core/db/migrations/0002_actor_ids_as_text.sql`, applied to both `booking_dev` and `booking_test`.
- [x] Gate: bugs 1, 2, 3, 6, 14, 15, 16, 20 regression tests pass (`tests/regression/*.test.js`), plus `illegal-state-transitions-rejected` and `all-inserts-go-through-createBooking` (grep-based). The 50-parallel-request concurrency test (`no-double-booking-under-concurrency`) was run 50 times in a loop: 50/50 passes, zero flakes.
- [x] `npm run check` green: **133/133 tests** (unit + integration + regression), syntax check, venue config validation.
- [x] Commit `phase 3: booking engine`.

**Bug found and fixed during this phase (not left for Kenan to discover):** two test files used hardcoded literal `Idempotency-Key` values across runs (e.g. `'first-slot'`, `'key-1'`). Since `idempotency_keys` rows are never cleaned up between test runs (by design — they're real production data in the real app), a second run of the suite silently replayed a *previous* run's cached response instead of re-exercising the rate-limit/resume logic, masking a real assertion. Fixed by suffixing every test Idempotency-Key with the test's own randomly-generated actor id, so every run is independent. Also fixed: the same test's rate-limit window was initially 60 real seconds, which could straddle a wall-clock window boundary on a slow run and reset the counter mid-test (a genuine flake risk, not a product bug, since rate-limit windows are keyed off real `Date.now()`, not the injectable test clock) — widened to a 1-hour window for test determinism.

## Phase 4: Payments — **DONE**

- [x] `core/lib/events.js` — the in-process event bus ARCHITECTURE.md's Phase 1 section already described but that was never actually written; added now since payments is the first module that needs it (non-critical side-effect hooks only — see its own header comment for why it's deliberately NOT how booking confirmation gets wired to a payment).
- [x] `core/modules/payments/{fake-adapter,stripe-adapter,adapter}.js` — one interface (`createIntent`/`updateIntent`/`cancelIntent`/`retrieveIntent`/`createRefund`/`constructWebhookEvent`), picked by the new `PAYMENTS_ADAPTER` env var (`fake` default, `stripe` required in production — mirrors `AUTH_ADAPTER`'s dev-adapter production guard exactly, including the regression test for it). Stripe API shapes (PaymentIntents + Payment Element, exact webhook event names, Afterpay NZD range) verified against current docs.stripe.com, not memory — see DECISIONS.md D4.3.
- [x] `core/modules/payments/index.js` — `createOrReuseIntent` (one active intent per booking under an advisory lock, amount always from `pricing_snapshot.charge_now_cents`, `ALREADY_PAID` guard), `createAdjustmentIntent`, `createRefund` (refund-never-exceeds-paid, checked twice), `recordManualPayment` (audit-logged), `handleWebhookEvent` (dedupe via `stripe_events`, dispatches all 6 required event types, refreshes the intent description/metadata after every transition so it never goes stale), `afterpayEligible()`/`buildDescription()` as pure, independently-tested helpers.
- [x] `core/modules/booking/index.js` additions — `confirmBookingForPayment`, `releaseBookingForCanceledPayment`, `markBookingPaymentStatus`, `applyManualPayment`, `applyRefund`, `confirmOrReleaseLatePayment` (bug 19): payments calls through these rather than writing `bookings` itself ("modules own their tables").
- [x] `POST /webhooks/stripe` wired into `server.js` (raw body mounted ahead of the global `express.json()`, `auth: 'signed-webhook'` tier).
- [x] `core/modules/payments/CLAUDE.md` written, including the one deliberate deviation from BUILD.md's literal wording (see below).
- [x] Gate: bugs 4, 5, 10, 11, 19 regression tests pass, plus `refund-never-exceeds-paid`. `npm run check` green: **183/183 tests**, run 3 times in a row with zero flakes after the race fix below.
- [x] Commit `phase 4: payments`.

**Judgment call (see DECISIONS.md D4.1):** BUILD.md 8.2 says holds are "released immediately on payment failure." Implemented literally, `payment_intent.payment_failed` would release the hold on the very first declined card, even though Stripe's own PaymentIntent typically stays `requires_payment_method` and the customer can retry on the same Payment Element — releasing the hold there would recreate exactly the "customer mid-booking gets locked out" failure mode the brief elsewhere warns against (bug 6). This build only releases the hold on `payment_intent.canceled` (a genuinely terminal state); a declined attempt just marks `payment_status: 'failed'` without touching the hold. Flagging this for Kenan's sign-off in the final report — happy to revert to the literal reading if that's not the intent.

**Bugs found and fixed during this phase (not left for Kenan to discover):**
1. **Schema**: `payments.provider` is `CHECK (provider IN ('stripe', 'manual'))`, so recording a fake-adapter payment as `provider = 'fake'` failed that constraint outright. Fixed by having the fake adapter's payments recorded as `'stripe'` (it impersonates Stripe's shape exactly, so that's what the data model should say) — no migration needed, just `providerColumn()` in payments/index.js.
2. **Race condition**: `handleIntentSucceeded` originally did a plain `SELECT state` outside any transaction to decide "normal confirm" vs. "late-payment path", then acted on that decision in a *separate* transaction. A concurrent `createBooking` call anywhere else (its lazy-expiry sweep is table-wide, not scoped to one resource) could flip the booking to `expired` in the gap between the check and the act, throwing `ILLEGAL_TRANSITION` instead of correctly routing to the late-payment path. Found by the `late-payment-confirms-or-refunds` regression test failing only when run alongside the rest of the suite, never in isolation — a classic test-order-dependent race. Fixed by always attempting the direct confirm first (one transaction) and falling back to `confirmOrReleaseLatePayment` only on a genuine `ILLEGAL_TRANSITION`, which closes the window entirely.
3. **Missing `paid_cents`**: the late-payment "refund required" path left `bookings.paid_cents` at 0 (since the booking was deliberately never confirmed), which made the subsequent automatic refund fail its own `refund-never-exceeds-paid` check (refunding money that, per our own books, was never paid). Fixed by recording `paid_cents` in that path too — it tracks money the processor actually captured, independent of whether the booking itself got confirmed.
4. **Test fixture gap**: `cleanupBookings()` (shared test helper) didn't delete `payments`/`refunds`/`audit_log` rows before deleting bookings, so any Phase 4 test tripped a foreign-key violation on teardown. Extended the helper rather than duplicating cleanup per file.

## Phase 5: Notifications — **DONE**

- [x] `notifications.templates` schema tightened (core/lib/config.js) — structured per-event `{sms?, email?{subject,body}}`, `todoOr()` escape hatch preserved, merge-field whitelist (`name`/`ref`/`date`/`time`/`package`/`total`/`manage_url`) enforced **at boot**, not send time. Fixed a real gap while writing this: the original merge-field regex only matched `[a-zA-Z_]+`, so a typo'd field containing a digit (e.g. `{{card_last4}}`) silently passed through unvalidated and would have shown up literally in a customer's message — widened to match any `{{token}}` so anything not on the whitelist is caught.
- [x] `core/modules/notify/{twilio-adapter,email-adapter,fake-adapter,adapter}.js` — one `send()` interface, `NOTIFY_ADAPTER` env-gated (`fake` default, `live` required in production — same pattern as `AUTH_ADAPTER`/`PAYMENTS_ADAPTER`). Twilio status-callback event names and signature verification approach verified against current docs (source-driven-development).
- [x] `core/modules/notify/index.js` — `enqueue` (outbox insert, dedupe via `ON CONFLICT DO NOTHING`), per-event helpers (`enqueueBookingConfirmed`/`PaymentFailed`/`Cancelled`/`Refunded`/`LatePaymentAutoRefund`), `sendDueReminders` (proactive window poll), `sendDue` (worker sender: `FOR UPDATE SKIP LOCKED`, exponential backoff, max-attempts cap), `wireNotifications` (subscribes to the event bus). `DEFAULT_TEMPLATES` provides generic, non-branded fallback copy for a venue still marked `"TODO"` (D0.1 — never invent a venue's real voice, but the engine needs something functional to exercise).
- [x] `core/lib/events.js` finally has a real consumer: `payments/index.js` now emits `booking.confirmed` / `payment.failed` / `booking.canceled` / `payment.refunded` / `payment.late_refund` / `admin.alert` after its own transactions commit — never from inside one, which is what makes "a notification failure never blocks or rolls back a booking" true structurally. `wireNotifications` is called once, in the **web** process (`server.js`) — the **worker** process never touches the bus, only `notifications_outbox` directly (the cross-process hand-off the outbox pattern exists for).
- [x] `POST /webhooks/twilio-status` wired into `server.js` (urlencoded body mounted ahead of the global `express.json()`, signature-validated via `TWILIO_AUTH_TOKEN_FOR_CALLBACKS` falling back to `TWILIO_AUTH_TOKEN`).
- [x] `core/modules/notify/CLAUDE.md` written, including the process-boundary note above.
- [x] Gate: `outbox-dedupe-no-duplicate-sends`, `notify-retry-backoff-then-gives-up`, `notification-failure-never-blocks-booking` all pass. `npm run check` green: **215/215 tests**, full suite run 3 times with zero flakes after the test-isolation fix below.
- [x] Commit `phase 5: notifications`.

**Bugs found and fixed during this phase:**
1. **Schema gap**: the merge-field regex (`[a-zA-Z_]+`) didn't match digits, so `{{card_last4}}`-style typos in a venue's templates would have silently passed boot validation and gone out literally in a real message. Widened to catch any `{{token}}`.
2. **Test-only race, but a real one**: `sendDue`'s claim query (`FOR UPDATE SKIP LOCKED` over *all* due rows — correct for a real worker) has no reason to care which test created a row, so parallel test files sharing one `notifications_outbox` table could "steal" each other's pending rows mid-test, occasionally sending a row with the wrong adapter or racing a retry-count assertion. Added an optional `dedupeKeyPrefix` filter to `sendDue` (legitimate in production too — lets a deployment shard outbox processing) and scoped every test that calls it to its own rows. Confirmed fixed by running the affected files together repeatedly, including once in a configuration that reproduced the original failure before the fix.

**Judgment call:** BUILD.md 8.3's "alert admin after repeated failures" (for webhook processing errors) is implemented as alerting on *every* failure, not after some repeat-count threshold — tracking "repeated" would need an attempts counter on `stripe_events` that doesn't exist, and Stripe's own retry schedule (up to 3 days) means an admin seeing the first failure sooner is arguably better than seeing nothing until some arbitrary Nth retry. Noted in DECISIONS.md D5.4 as a simplification, not a re-reading of the brief's intent.

## Phase 6: Edit, move, cancel — **DONE**

- [x] `core/modules/booking/index.js` additions — `quoteEdit`/`editBooking` (customer: cutoff-enforced, re-prices, re-checks capacity excluding self, delta vs. `paid_cents`), `quoteCancel`/`cancelBooking` (customer: policy refund; admin: any amount with a required reason, capped at what's available), `moveBooking` (admin: no cutoff, required reason, `waiveDelta` option, keeps the existing row's `ref` and payment — never creates a new booking). All four write an `audit_log` row (before/after).
- [x] Deliberately kept out of `payments` entirely: `editBooking`/`moveBooking`/`cancelBooking` only ever touch `bookings`/`booking_consumption`/`booking_items`/`audit_log` and return `{ ..., deltaCents }` / `{ ..., refundAmountCents }` — the caller (Phase 7/8's admin/customer routes) calls `payments.createAdjustmentIntent`/`createRefund` afterward if non-zero. Keeps the one-directional `payments → booking` import (no cycle).
- [x] Gate: `move-booking-keeps-payment-and-ref` (bug 12), `edit-price-delta-charges-and-refunds` + `edit-excludes-own-consumption` (bug 13) all pass, plus cancel-quote/edit-quote previews and audit-row assertions. `npm run check` green: **231/231 tests**, full suite run 3× and the 50-parallel concurrency test run 20× with zero flakes after the fixes below.
- [x] Commit `phase 6: edit move cancel`.

**Bugs found and fixed during this phase (not left for Kenan to discover) — both are real, not test-only:**
1. **Timezone-dependent date corruption.** `pg`'s default parser for `DATE` columns builds a JS `Date` from *local* calendar components; calling `.toISOString()` on it (as `formatLocalDate()` did in three modules) silently shifts the calendar date backward by the server process's own UTC offset whenever that offset is positive — e.g. a server running in `Pacific/Auckland` (UTC+13, this dev machine's own timezone) reads `local_date = '2026-12-29'` back as `'2026-12-28'`. This is exactly the class of bug hard rule 3 exists to prevent, and it was silently correct everywhere up to now because nothing had exercised a *write path that re-derives a date from an already-stored row* until `editBooking` did. Found via a capacity-check test ("an edit that would exceed capacity") that should have failed and didn't — the edit was silently relocating the booking to the wrong calendar day, onto a resource with nobody else on it. Fixed at the root in `core/lib/db.js`: `pg.types.setTypeParser(1082, v => v)` makes every `DATE` column come back as the plain `'YYYY-MM-DD'` string Postgres already has, never a `Date` object, everywhere in the app at once. The `formatLocalDate` helpers keep a defensive Date-handling branch (now using local, not UTC, getters) in case anything ever hands them a real Date regardless.
2. **State-machine gap, not just a test gap.** `confirmBookingForPayment` blindly called `transition(state, 'CONFIRM')`, which is illegal from `'expired'` — but bug 19's late-payment path needs to revive an expired-but-still-available booking to `confirmed`. This never surfaced in Phase 4 testing because the "still available" branch only runs after the booking has *already* transitioned to `'expired'`, which only happens if something else's lazy-expiry sweep won the race first — a real but infrequent cross-test timing window. Fixed by keeping `'expired'` fully terminal in the *general* transition table (a generic caller must never confirm an expired booking without re-checking capacity) and giving `confirmOrReleaseLatePayment` its own direct, narrowly-scoped UPDATE for the revival — safe only because the capacity re-check immediately above it, inside the same transaction, is what makes it safe. Also added an explicit guard: a booking the customer or admin *deliberately* cancelled is never reclaimable this way, no matter how much capacity reopens.

## Phase 7: Admin API and UI — **DONE**

- [x] `core/api/routes/admin.js` + `core/modules/admin/{reports,blocks,audit,notes,csv}.js` — today overview (stats, per-slot capacity strip, next 7 days, needs-attention), bookings table (server-side sort via whitelist, filters, search, pagination, CSV), booking detail (items, payments, refunds, audit timeline), create/move/cancel/refund/manual-payment/complete/no-show/resend/note, blocks, customers (list, detail, correct, export, anonymise), reports (run sheet, food prep, revenue), audit viewer.
- [x] `core/api/routes/customer.js` — customer booking routes with ownership checks (defence in depth: route + module).
- [x] `core/web/admin/` — responsive no-build admin SPA served at `/admin` (touch-sized targets, sticky headers, filters in URL, print styles, two-step confirm + required reason on destructive actions).
- [x] Customer privacy tools in `core/modules/customers` (export, correction with E.164 normalisation, anonymise).
- [x] **Migration `0003_payments_provider_fake.sql`**: fake-adapter payments are now recorded as provider `'fake'` (was `'stripe'`, D4.4 → superseded by D7.1). Applied to `booking_dev` and `booking_test`.
- [x] Gate: bugs 8, 9 (`whole-venue-null-food-not-malformed`, `multi-flavour-rows-aggregate`, `split-must-sum`), role tests staff vs admin, `ownership-idor-all-customer-routes`, reports against created data, new `admin-extras-http` tests. `npm run check` green: **256/256 tests**.
- [x] Commit `phase 7: admin`.

**Known gap (D7.2):** the admin UI signs in with a pasted bearer token (dev adapter). Real Firebase sign-in for staff/admin ships with the shared Firebase client work in Phase 8; the API side (revocation-checked Firebase verification) is already done.
**Not done:** no `scripts/seed.mjs` yet (reports are tested against data the tests create); belongs with Phase 9 tooling. The admin UI has not been exercised in a real browser this phase — only served and syntax-checked; browser screenshots come with Phase 8's verification pass.

## Phase 8: Customer UI, interaction and sites — **DONE**

- [x] Shared flow, countdown, UI helpers, `clay`/`plain` themes, contrast + sameness + base.css checks, public/customer API additions (see commit `phase 8 (part 1)`). Bug 7 fixed (one canonical UTC `expires_at`); customer cancel now issues its refund.
- [x] **Unique UI per venue (Kenan's rule, D8.5):** `theme.json` must declare concept, layout, signature and motion, unique across venues, enforced in `npm run check`; flow skinnable via `venues/<slug>/theme/overrides.css` and `body[data-layout]` / `#flow[data-step]` hooks.
- [x] **Wonder World, direction C "Soft-play playground" (picked by Kenan 2026-10-17):** self-hosted Baloo 2 + Quicksand, clay tokens with the C palette, blob-panel site (`venues/wonderworld/site/`) with a live play map built from the venue's real packages, ball-pit tap trail (capped at 40, off under reduced motion), gallery lightbox, FAQ accordion, sticky mobile CTA, first-load bouncing-balls screen (skipped on repeat visits, capped 1.2s), flow skin in `overrides.css`. Rebound has a minimal placeholder site.
- [x] Section 11.5: screenshots of the site and all 7 flow steps at 390/768/1440 in `docs/screenshots/wonderworld/`, reviewed by eye (fixed a stray "null", a stretched button, calendar overflow and a tiling background found that way). Interaction tests: hover/press, lightbox by keyboard with focus return, accordion ARIA, skeleton then resolve, sticky CTA, reduced-motion, price ticker equals the server quote.
- [x] Performance (`docs/perf-wonderworld.json`, home page, 390px, **unthrottled local run with system Chrome, not a Lighthouse score**): LCP 396 ms, CLS 0, JS 4 KB gzip (budget: LCP < 2.5 s, CLS < 0.1, JS < 150 KB). Needs a throttled-4G Lighthouse run on the deployed site before launch.
- [x] Gate: bug 7 tests, contrast and sameness checks, headless smoke test of the whole flow against fakes, screenshot and interaction tests, budget recorded. `npm run check` green: **276/276 tests**.
- [x] Commit `phase 8: customer ui and sites`.

**Placeholders still to replace before launch:** real Wonder World photos (gallery tiles are labelled placeholders), logo and mascot, venue contact details (shown as "coming soon"), further packages. Site copy contains only facts taken from `venue.json`. Firebase sign-in and the Stripe Payment Element paths are written but untested without credentials; admin UI still uses pasted tokens (D7.2).

## Phase 9: Ops, import, tooling — **DONE**

- [x] `scripts/backup.sh` (pg_dump streamed into gpg or age, rclone upload, 7/4/6 retention via tested `scripts/lib/retention.mjs`, status-URL pings) and `scripts/restore-test.sh` (decrypt, restore into a throwaway DB, row counts, latest booking, FK orphan check, drop). **Both were run for real** against `booking_test` in `tests/integration/ops-scripts.test.js`; the dump on disk is verified encrypted.
- [x] `scripts/deploy.sh` / `scripts/rollback.sh` / `ecosystem.config.cjs`: tag-based releases, symlink switch, PM2 reload, health check, automatic rollback, `--dry-run`. **Written, syntax-checked and dry-run tested only; never executed against a host.**
- [x] `scripts/bundle.mjs`: core + only the named venue; no tests, docs, build briefs or other venues. `bundle-contains-no-other-venue` found a real leak (`.env.example` named a venue) which is fixed.
- [x] `scripts/new-venue.mjs` (neutral scaffold with unique TODO identity), `scripts/seed.mjs` (fake data, refuses production), `scripts/import-bookings.mjs` + `core/modules/import` (dry-run default, row-numbered errors, idempotent via migration `0004_booking_external_ref.sql`, goes through `createBooking`, imported payments are `manual`/`imported` rows with no notifications) with a sample CSV and mapping in `scripts/samples/`.
- [x] `RUNBOOK.md`, `ONBOARDING.md`, root `CLAUDE.md`, `core/modules/{import,ops}/CLAUDE.md`.
- [x] Required tests: bug 17 `no-hardcoded-hosts` (plus the real restore drill), bug 18 `deploy-dry-run-prints-all-steps`, `bundle-contains-no-other-venue`, `no-venue-names-in-core` (both grep tests mutation-checked: they fail when a violation is planted), import dry-run/apply/idempotence/conflict tests, scaffold and seed tests. All scripts pass `bash -n` / `node --check`.
- [x] `npm run check` now also runs `npm audit --omit=dev --audit-level=high`. **Upgraded nodemailer 6 to 10** (high-severity advisories). One moderate advisory remains (`uuid` via firebase-admin); the only offered fix downgrades firebase-admin, so it is left and recorded (D9.3).
- [x] Commit `phase 9: ops import tooling`.

**Bugs found and fixed this phase:** `restore-test.sh` passed psql options after the connection URL, which this psql ignores (found by the real drill); bundle path handling on Windows tar; **Windows-1252 bytes left in `core/modules/customers/index.js`** by an earlier scripted edit (repaired to UTF-8; CLAUDE.md now says to pass `encoding='utf-8'`).

**Gaps:** no `scripts/reconcile-payments.mjs` (BUILD.md 8.3 mentions it; not in Phase 9's list, so left for Phase 10 to decide); `seed.mjs` runs only against a database you point it at and has no `--clean`; dry-run import cannot see two rows in one file that clash with each other.

## Phase 10: Hardening and handover — **DONE** (see Open items for what is NOT verified)

- [x] **Security self-review** of every handler against BUILD.md section 10, gaps fixed (list below). New `tests/security/` suites: `http-hardening` (real server pipeline), `audit-trail`, `static-rules`, plus `tests/unit/auth-failure-throttle`.
- [x] Regression suite complete: every test name in BUILD.md section 9 and the "also required" list exists and passes. Two were only token coverage before and are now real tests: `pricing-snapshot-immune-to-config-change`, `split-must-sum` (end to end through `createBooking`).
- [x] `RUNBOOK.md`, `ONBOARDING.md`, root `CLAUDE.md`, `README.md` (commands from a clean checkout to a local demo), per-module `CLAUDE.md` files.
- [x] `scripts/reconcile-payments.mjs` + `core/modules/payments/reconcile.js` (dry-run by default, `--apply` audit-logged), tested.
- [x] Commit `phase 10: hardening and handover`.

**Real defects found by the self-review and fixed:**
1. **Forged/unsigned Stripe webhooks returned 500, not 400** (the SDK sets `err.type`, not `err.name`). Stripe would have retried them for days and each would raise an admin alert. Now 400, tested against the real Stripe adapter.
2. Audit rows never recorded **IP or request id** (columns existed but nothing filled them), and refunds, admin-created bookings, block create/delete and resend-confirmation were **not audited at all**. Now one helper (`core/lib/audit.js`) records everything with request context.
3. **No secret scan** in `check.mjs` (required by section 10). Added, never prints values.
4. **Content-type was not enforced**, **no Permissions-Policy**, **no CORS allowlist**, **rate-limit tiers not configurable via env**, **the `auth` rate-limit tier was defined but unused** (failed tokens now count against it per IP and return 429).
5. **No honeypot or bot-check hook** (added; hook off by default).
6. One **unbounded string** in a route schema, plus missing length caps on many free-text fields.
7. **No tests for log redaction or for "SQL is parameterised only"**; both added.

**Section 10 checklist, what was checked:** pipeline order and per-route auth tier; zod on every body/query/param with unknown fields rejected and string/array caps; content-type; Postgres rate-limit tiers; roles from verified claims only; Firebase revocation check; ownership checks on every customer route (IDOR test); Stripe raw-body signature and Twilio signature with 400 and no body echo; CSP/frame-ancestors/nosniff/referrer/permissions headers (HSTS on in production wiring); CORS allowlist; secrets validated at boot, `.env` ignored, secret scan; error envelope without internals; log redaction; parameterised SQL; least-privilege DB role with append-only audit log; audit coverage and context; honeypot and bot hook; lockfile, `npm audit`, documented dependencies; frontend (no inline script, no dynamic HTML, no unsafe external links); privacy tools; encrypted backups.

**Residual risk:** see Open items.

---

## Open items / blockers

**Not verified against any real service (fakes only):** Stripe (PaymentIntents, Payment Element, Afterpay, webhooks beyond signature-rejection with a dummy key), Twilio (SMS and status callbacks), SMTP email, Firebase (sign-in popup, token verification and revocation), Cloudflare Turnstile. API shapes were checked against current vendor docs where noted in DECISIONS (D4.3, D5.x), but no real test-mode call was made.

**Never executed against a host:** `scripts/deploy.sh`, `scripts/rollback.sh`, PM2 `ecosystem.config.cjs`, rclone upload and retention against real storage. (`backup.sh`/`restore-test.sh` HAVE been run locally with gpg; `bundle.mjs` has been run.)

**Needs a decision or input from Kenan:**
- Wonder World real data: packages beyond Whole Venue Hire, add-ons and prices, availability windows (current window/duration for Whole Venue Hire are placeholders), contact details, domains, logo, real photos, GST status, the Friday/Saturday and 1h30 slots mentioned in BUILD.md. All are `TODO` in `venues/wonderworld/venue.json`.
- Rebound: brand direction, packages, and a design pass (three directions in its own DESIGN.md).
- D4.1: holds are released only on `payment_intent.canceled`, not on the first declined card (the literal reading of 8.2 would lock a customer out of retrying). Confirm or ask me to revert.
- Admin UI sign-in is a pasted token (D7.2); real Firebase sign-in for staff/admin still to be wired in the UI.

## Known TODO(verify) items

- All Wonder World Westgate package names, prices, exact availability windows and add-ons (no `reference/www` was present; nothing invented).
- Afterpay NZ/NZD eligibility and limits were checked against Stripe docs in Phase 4 but not against a live account.
- Throttled-4G Lighthouse run on a deployed Wonder World site (local numbers are in `docs/perf-wonderworld.json`).

