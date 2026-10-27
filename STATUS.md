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

## Phase 11: Headless direction + WellyPutt — **COMMITTED ON `main`** (2026-10-25)

Three commits, fast-forwarded onto `main`: `5a0bb2f` (the phase, the admin
rebuild and four money fixes), `8765efb` (the booking flow's golf theme) and
the polish pass below. Nothing is pushed — this repository has no remote.

Read this section first if you are picking the build up. Everything below is
**staged or in the working tree, not committed**. `npm run check` is green:
**376 tests, 0 failures**, all gate sections passing.

### What changed in direction

Core is now **headless**. It ships the API, the shared admin, and a reusable
browser client only: `core/web/client.js` (transport, retries, `ApiError`),
`core/web/flow.js` (the booking journey state machine, one countdown, resume
after refresh) and `core/web/countdown.js`. A venue's customer-facing frontend
— `theme/`, `site/`, `app/` — now lives entirely under `venues/<slug>/`
(DECISIONS **D11.1**). The old shared `base.css`, themes and the per-venue
sameness/contrast checks were removed from the gate, so **hard rule 9 in
CLAUDE.md and ONBOARDING.md sections 2 and 5 are now stale** and still describe
the old world.

The v1 API is `/api/v1/*` and its wire format is **snake_case everywhere**.
Modules stay camelCase; `core/api/router.js` converts after validation and on
the way out. Clients (`client.js`, `flow.js`, the admin UI) speak the wire
format **verbatim** — there is deliberately no conversion layer in the browser
(**D11.4**).

### Blockers found and fixed in the refactor (it did not build before this)

1. **`startPayment()` always returned `false`** (`core/web/flow.js`). Its inner
   `run()` callback returned nothing, so `ok !== undefined` was never true —
   every review→pay advance reported failure although the hold succeeded.
2. **`init()` clobbered the saved journey.** `changed('ready')` persisted the
   empty fresh state *before* `readSaved()` ran, so resume-after-refresh could
   never find the hold.
3. **`requestHold`'s internal rate limiter ignored the configured tiers**, so
   env overrides did nothing. The route now passes the hold tier through.
4. **A test leaked a venue-wide block per run.** `admin-customer-routes-http`
   asserts staff *cannot* delete a block, so it never cleaned one up; 18 had
   accumulated, each covering `2027-03-01→02Z`, which in NZ time silently
   killed 2027-03-02 for every other suite.
5. **The shared admin UI was dead on load** — half-migrated to snake_case
   (~30 camelCase reads against snake_case responses), plus `d.next7Days`
   where the API returns `upcoming_days`. This broke the admin for *every*
   venue, not just the new one.
6. `tests/integration/ops-scripts.test.js` imported the deleted
   `scripts/lib/theme-checks.mjs`, and `scripts/new-venue.mjs` still read
   `_template/theme/theme.json`, which the refactor deleted — the scaffold
   tool was broken.

### Three new core features (all config-driven, all with tests proving existing venues are unchanged)

See DECISIONS **D11.3** for the full reasoning.

- **`ticket_tiers` pricing** — named tiers with their own prices and a
  `counts_as` adult/child mapping, plus fixed-price bundles with several valid
  compositions. The guest split is **derived** from the tickets, so a client
  cannot contradict what it is paying for. Keys are restricted to lowercase
  snake_case because a bundle's `compositions` is a map keyed by tier key and
  the wire format snake-cases object keys.
- **Deposits** — per *package*, not per venue. Changes only
  `charge_now_cents`; lines, tax and total are untouched. `non_refundable` is
  **withheld** from a refund rather than altering the policy percentage.
- **Date-ranged availability overrides** — optional inclusive `from`/`to` plus
  a `season` label, so holiday hours can open a weekday the base rule never
  offers. Precedence: season → plain weekday override → base rule.

### The new venue: `venues/wellyputt`

WellyPutt Mini Golf, Wellington. Config, ported site (8 pages, 21 images,
self-hosted Outfit + Inter), and a booking app built on the headless
controller. A real booking was taken end to end against the fake payment
adapter. **`venues/wellyputt/BRIEF.md` is the source of truth for this venue**
and lists ~20 `TODO(verify)` items.

All unresolved money is **deliberately fake demo data** — group packages
$99.00, add-ons $1.00, a 25% deposit, and a placeholder peak season range
(`2026-12-20`→`2027-02-01`). Do not read real prices off the group packages.
Rounds carry the venue's real published prices ($24 / $20 / $18, $66 Family
Pass).

**Not built, awaiting Kenan:** guest checkout. Core cannot do it without an
auth change (`authMiddleware` 401s any `customer` route without a token, and
ownership is `customers.auth_uid = actor.uid`). The data model already allows
it — `auth_uid` is nullable and `createWalkInCustomer()` already creates
customers without one. The proposed smallest change is written up in
`BRIEF.md` section 8.4; it is bigger than any of the three features above.

### The shared admin dashboard (rebuilt 2026-10-25)

`core/web/admin/` was rebuilt from a plain table list into a dashboard a venue
owner can work in. It is still one shared build for every venue: its name,
logo, primary colour, packages, guest capacity, opening window and whether food
features apply all come from **`GET /api/v1/admin/config`**, which reads
`venue.json`. No venue is named anywhere in it.

- **Calendar** (the main view): month / week / day, defaulting to week.
  Bookings are blocks at their time, coloured by state, laid out in lanes per
  CLUSTER of overlap so one busy hour does not squeeze the rest of the day into
  slivers. Closures render hatched. Dragging an empty range offers a booking or
  a closure, prefilled. A per-day capacity strip shows PEAK concurrent guests
  against the venue's capacity, which is the number that tells staff how full
  they are. One call per range: **`GET /api/v1/admin/calendar?from_date=&to_date=`**.
- **Overview**: bookings today, guests expected, revenue today and **balance
  owing**; today's slots, the next 7 days, needs-attention and balances due.
  **Food prep appears only when the venue config actually has food** — a
  required food choice, a split-across-variants add-on, or a variant with
  dietary tags. WellyPutt has none, so it is hidden. Wonder World is *also*
  hidden today, because its add-ons were never filled in (they are still TODO
  from Phase 8); it will appear by itself once they are.
- **Booking detail** in a side panel and as a full page: ticket lines off the
  pricing snapshot, payments, balance owing, notes, audit timeline, and a
  **cancel refund preview showing the policy percentage and any withheld
  non-refundable deposit before anything is confirmed**.
- Bookings list, Customers, Blocks, Reports and Audit restyled to match.

**Bugs fixed while rebuilding it**

- `payments.options`-style drift: the bookings table's query schema used
  `fromDate`/`toDate` while every sibling was snake_case, so `.strict()`
  rejected the date filter the UI sent. Now snake_case like the rest of v1.
- `/admin/config` did not exist at all, though `core/web/client.js` already
  referenced it.
- **Failed bookings left orphan customers.** `createBooking` resolved the
  customer BEFORE its transaction, so the commonest failure of all — the slot
  was taken — committed a row holding that person's name, email and phone for a
  booking that never existed. Those rows then sat in the customer list and in
  any data export. The customer is now resolved inside the transaction, after
  the capacity check (`tests/regression/failed-booking-leaves-no-orphan-customer.test.js`).
- The dashboard advertised a `deposit_paid` payment status that the schema does
  not have; the filter lists now mirror the table's own CHECK constraints.
- **The dashboard could render before it knew the venue.** Changing the hash
  fires `route()`, which can happen while `boot()` is still fetching
  `/admin/config` — following a nav link in the first moment of a cold load, or
  landing on `/admin/` and being sent to `#/overview`. Views read `CONFIG`, so
  the page died on "Cannot read properties of null". `route()` now awaits boot.
- **A flaky gate, introduced by the new `/admin/me` tests and then fixed.** The
  auth-failure throttle buckets on the client IP alone, so every test file that
  provokes a 401 shares one bucket on 127.0.0.1; two more failing requests
  tipped `tests/integration/pipeline.test.js` over, and its 401 assertions came
  back 429. That file now raises its auth tier out of the way, as
  `tests/helpers/admin-app.js` and `tests/security/http-hardening.test.js`
  already did. Worth remembering: **a test that asserts on a 401 or 403 body
  must set its own auth tier**, or it is at the mercy of every file beside it.

**Money bugs found by review and fixed (2026-10-25)**

A review of this phase's diff found four faults on the money path, all of them
in the deposit feature this phase added, and all invisible to the gate.

- **The online path marked a deposit booking fully paid.**
  `confirmBookingForPayment` hardcoded `payment_status = 'paid'`, so a $100
  deposit on a $400 booking read as settled — and locked the customer out of
  the balance, because `createOrReuseIntent` refuses a paid booking. Fixed by
  giving the state a name of its own: `partially_paid` (migration `0006`,
  DECISIONS **D11.5**), decided for every path by one helper,
  `paymentStatusFor(paid, total)`.
- **Editing a deposit booking demanded the whole balance.** The delta was
  `new total − paid`, true only when a confirmed booking has paid in full. Now
  measured against what checkout asks for online (**D11.6**), which also stops
  collect-on-arrival add-ons being charged online on an edit.
- **Refunds were booked against the newest payment only.** On a booking whose
  balance was taken at the till, the newest payment is the `manual` row, so a
  refund made no provider call at all while `refunded_cents` still rose — the
  books recorded money going back that never moved. Refunds are now allocated
  across the payments they came from (**D11.7**).
- **The deposit test was what hid all of this.** It simulated the online
  payment with `applyManualPayment`, the one path that already handled a
  partial payment correctly, so every assertion was about a booking shape
  production never produced. It now drives the real
  `confirmBookingForPayment`, and the suite is 401 tests (was 389): new cases
  cover the deposit status, taking the balance afterwards, refusing a second
  online charge, the edit delta with and without a deposit, and refund
  allocation across a card and a till payment. Each was confirmed to fail
  without its fix.

**Visual direction (reworked 2026-10-25 after review)**

The first pass was the generic SaaS-card kit — every block an identical rounded
white box with the same shadow, ALL-CAPS eyebrow over each figure, system font,
no dark mode. Reworked against what the screen actually is: a venue's **day
book**, worked at a front desk during a shift.

- **Boxes only where something is a bounded surface.** The calendar grid, the
  slide-over, and the two exception panels on Overview. Everything else is
  ruled rows, headings with a rule running off them, and whitespace. Overview
  carries 2 boxes and 26 ruled rows; every other view carries none.
- **Composition over uniform grids.** Overview opens on a greeting — time of
  day read in the *venue's* timezone, with the signed-in person's first name
  from the new `GET /admin/me` (verified token claims only; the dev adapter has
  no name, so it falls back to the email's local part, then to no name at all).
  Under it a plain sentence about the shape of the day, then the four figures,
  then two *unequal* columns: the record of the day, and what needs attention.
- **The four figures are drawers.** Each is a `<details>` whose summary is the
  number and whose body is the working behind it — the day's slots under the
  booking count, revenue by package under what was taken, the outstanding
  bookings under what is owed — so nothing is repeated elsewhere on the page.
  `<details>` because it is keyboard-operable and announced correctly with no
  state handling of our own; open/closed is remembered per figure per device.
  Bodies are capped and scrolled so one long list cannot set the height of the
  three beside it. The separate "Money owed" panel went away into the fourth.
- **Typeface: Archivo**, self-hosted in `core/web/admin/fonts/` (the CSP allows
  no third-party fonts). A grotesque with squared counters and tabular figures,
  which is what a screen of times, counts and money needs. Only the `latin`
  subset ships, so any glyph outside it (`←`, `→`, `✕`) was replaced with words
  or Latin-1 equivalents rather than rendering as tofu.
- **Light and dark**, on warm paper / desaturated blue-charcoal, with three
  states — follow the device, or override it — remembered per device. The
  venue's own colour stays the single saturated thing on the page.

Screenshots at 1440 (light and dark) and 768 (dark) are in
`docs/screenshots/wellyputt/admin/`, one per view plus `overview-open-*` with
all four drawers pulled out. They are captured with Playwright against the dev
server; `npx playwright install chromium` is needed once before re-running it.

Note the demo data: the dev database holds bookings from more than one venue,
so `whole_venue_hire` (a Wonder World package) shows up in WellyPutt's figures
and calendar. `packageName()` falling back to the raw key is correct — a venue
would never see another's packages — but the screenshots are not clean.

### WellyPutt demo polish (2026-10-25)

Driven by four reviews in `docs/reviews/admin-2026-10-25/` (owner, front-desk
staff, maintenance, UI). Everything below is config-driven and venue-agnostic;
no venue name or package key entered `core/`.

**The data.** A per-venue database, `booking_wellyputt`, migrated and seeded;
`.env` points at it with `VENUE_SLUG=wellyputt`. This is what actually fixes
the demo's worst problem — Wonder World's `whole_venue_hire` at $2,899 in
WellyPutt's revenue — because the schema has no venue column and the design is
one database per venue. `scripts/seed.mjs` was rewritten: ordinary NZ names,
`@example.co.nz` addresses, no `[DEMO]` notes, the real ticket mix including
the Family Pass bundle, deposit-only group bookings, cancellations with real
refunds, no-shows, completions, a maintenance closure placed where it clashes
with nothing, and a `--clean` flag. It reports what the engine refused instead
of swallowing it, and its counts are measured rather than assumed. 48 bookings
over a fortnight; the `NODE_ENV=production` refusal is untouched.

**Names, not keys.** Packages, ticket tiers, bundles and add-ons all render by
their config names; audit actions read as English; actors are Staff / Online /
System rather than UUIDs; payment state is a chip worked out from the cents, so
a part-paid booking says "Deposit paid" instead of a stale stored "processing".
`/admin/config` now carries the tiers, bundles, add-on variants and buffers the
UI needs to do that.

**Honest capacity.** `peakAt` treats a package consuming `units: "all"` as
holding the whole venue for its duration and buffers, so a private session
reads 40/40 rather than 25/40. The overview's denominator is the busiest
moment — "peak 7/40 at 17:00" — not a day's running total, and the week bars no
longer colour the busiest day of the week as if it were at capacity.

**Prices that are not real say so.** A `price_placeholder` flag on a package
(new in the config schema) puts a "Placeholder" tag beside every figure it
produces — panel, lists, reports, new-booking summary. Set on WellyPutt's three
group packages, whose prices and deposits are still `TODO(verify)`.

**Taking a booking.** The new-booking form offers a stepper per ticket tier
plus the Family Pass compositions, sends `tickets`/`bundles` (it previously sent
only guest counts, which the engine refuses for a ticket-priced package — so
the venue's main product could not be booked at the desk at all), replaces the
free-text start time with a slot picker fed by the real availability endpoint,
and shows a live price beside the form.

**The booking panel.** Actions are grouped into titled cards with the
destructive one last. Payment method is a Cash / EFTPOS / Bank control; moving
a booking picks from the free times on the chosen day; manual payment, refund
and move each state what they will do and for how much before a Confirm. The
cancel preview is itemised — paid, deposit kept, refundable, refund — instead
of the contradictory "the policy refunds 100%, so $0.00 goes back".

**Calendar.** Exclusive bookings span the full column in their own style;
closures draw above bookings with a readable label; a colour legend sits in the
header; the off-brand purple is gone; more than three overlapping bookings
collapse to a `+N` chip that opens the day; cancelled and expired bookings no
longer take up lanes; tablets open on Day view.

**Polish.** The venue's accent and name come from a generated `/admin/brand.css`
so sign-in is branded on first paint with no blue flash; the sign-in field is
"Staff access key"; the theme toggle is a sun/moon icon; the duplicate Calendar
button is gone from the Calendar page; every action catches its own failure
into one replaceable line; removing a closure asks first. The run sheet carries
customer name, phone and arrival status, and printing the Reports page prints
the run sheet without the takings.

**Bug fixed in passing:** creating a closure converted the typed time with
`new Date()`, i.e. in the *browser's* zone, so a block drawn from another
timezone landed hours out (hard rule 3). It now converts through the venue's
zone; verified against luxon every half hour across both DST weekends in three
zones, 1726/1728 agreeing (the two are the repeated hour at the end of NZ
daylight saving, documented at the function).

### WellyPutt booking flow, golf theme (2026-10-25)

The venue's own app (`venues/wellyputt/app/`) restyled around one idea: you are
playing a round. Staged flow, sticky summary and brand tokens are unchanged;
the theme is carried by a ball, a flag and the line they sit on, and nothing
else. Flat shapes, no cartoons, no grass. All of it lives in the venue's new
`app/app.css` — core is untouched by the styling.

- **The putt.** A fairway line with one flag per step, labelled "Hole N of 5"
  (fewer when the package has no add-ons step). The ball rolls to the next flag
  on Continue, 400ms with a slight settle. Played holes are lime and are real
  buttons back to that step; the hole in play is white and breathes; holes
  ahead are outlined. On success the ball drops into a cup and the flag lifts.
  Under 700px the labels go and the current hole is named underneath.
- **The scorecard.** The summary is ruled rows with the card total at the foot,
  "Your card · $X". Group placeholder prices keep their tag.
- **Steppers and tee times.** The +/- buttons take the site's golf-ball hover:
  the ball rolls in behind the glyph, which stays put. Tee times that are
  filling up carry a small pin, and the selected one takes a lime outline.
- **Loading** is a ball running down a line, never a spinner.
- **Microcopy**, one pun per step at most: "Tee up your round", "Who's
  playing?", "Pick your tee time", and "Sink it" on the pay button.
- **Reduced motion** is honoured throughout: nothing rolls, the ball simply
  sits on the current flag, and the sunk ball rests in the cup as a still.

**One core change behind it.** "Nearly full" needed a number nobody was
returning. `assertCapacityAvailable` already computes the headroom to make its
decision, so it now hands that back, and `listAvailability` passes it on as
`remaining` on each slot — null for a package that takes the venue
exclusively, where the question has no answer. Additive, so every existing
caller is unaffected; covered by two tests in `booking-engine.test.js`.

**Two things worth knowing.**
- The brief asked for the tour reel on the confirmation screen "if the file
  exists in assets". It does not — there is no video anywhere in the venue's
  assets — so the sneak peek is three of the real hole photos instead, and the
  reel drops into the same place when the venue ships one.
- The demo database carries four "School Group" bookings at 11:00 on 9 Nov.
  They exist so a tee time is genuinely nearly full, which is the only way the
  pin and the calendar's `+N` collapse can be seen at all; the seeded fortnight
  on its own never fills a slot.

### Still to do

**Before the demo** — nothing known. `npm run check` is green at 405 tests, the
screenshots in `docs/screenshots/wellyputt/admin/` were taken from the seeded
database and reviewed, and a Family Pass walk-in booked through the admin
prices at $66.

**Before production**
- **Nothing stops two venues sharing one database.** The fix is to store the
  venue slug in the database and refuse to boot when it does not match
  `VENUE_SLUG`. Today the separation is a deployment convention only, and if it
  is ever broken customer details leak between venues and a whole-venue closure
  shuts every venue.
- **Cancel-then-refund is not atomic** (`routes/admin.js`): the booking is
  cancelled, then the refund runs separately, so a refund failure leaves a
  cancelled booking and an error on screen.
- **Blocks do not check existing bookings** and accept any `resource_key`; the
  seed works around this by placing its closure in a clear window.
- **No stale-response guard on the calendar**: stepping ‹ › quickly can render
  an older range last.
- **Accessibility**: the side panel does not trap or return focus, sortable
  headers are not keyboard-reachable and carry no `aria-sort`, and calendar
  state is conveyed by colour plus text but not by shape.
- Hard-coded `$` and browser locale rather than the venue's currency and
  locale; page size fixed at 50; calendar fallback hours duplicated on both
  sides.
- The `zod` advisory (D11.2) still stands.

**Asked for but not built**
- Group pipeline, no-show rate, revenue trend chart, a Payments tab, per-room
  calendar rows, Reviews — all recorded as LATER in the reviews.
- Guest checkout (D11.4 note) is still unapproved and unbuilt.

### Gate note

`npm run check` parses `npm audit --json` and fails on any high/critical
advisory **not** on an explicit accepted list. One entry is accepted:
`zod <4.6.6` (GHSA-mrhx-c7xc-m3w5), because the only fix is a zod 3→4 major
migration across every schema. Nothing is deployed (no release tags,
`deploy.sh` never run against a host, `dist/*.tgz` are stale local artifacts),
so live exposure is nil. **Revisit before the first deployment** — DECISIONS
**D11.2**.

---

## Phase 12: The Witching Hour demo venue — **DEMO READY** (branch `witching-hour-demo`)

A sales-demo mock venue for owner Clay: campy glow-in-the-dark haunted mini
golf, two locations (Brewtown Upper Hutt + Wellington City Te Aro). Built like
`wellyputt` on the headless engine. `venues/witching-hour/BRIEF.md` is the
source of truth; everything unconfirmed is a `TODO(verify)` in it and in
`venue.json`. Branch is not pushed (no remote). Stopping for review at each
scope area, per Kenan's phase-gate workflow.

### Gate 1 (DONE): two additive core fields + the venue config

- **Core, additive and default-safe** (every existing venue byte-identical):
  - `packages[].available` (default `true`). When `false` the engine refuses to
    offer or book the package — enforced in one place, `isSlotOfferable`, so the
    slot picker and `createBooking`'s offer check both honour it; import still
    bypasses the offer check, so historical rows for a switched-off package load.
    Public config serves it flagged, so a site greys the package out.
  - `packages[].min_age` (optional). Carried to public config for the venue app
    to warn on; **not** engine-enforced (a guest's age isn't part of a booking),
    so enforcement is the UI's job — a hard block would need age captured per
    booking, out of scope until a venue needs it.
- Tests added: schema default/accept/reject for both fields and a config-hash
  test (`config.test.js`), the offerability guard + "defaults to offerable" +
  "min_age doesn't gate" (`catalogue-availability.test.js`), public-config
  exposure (`catalogue-public-config.test.js`), and `wellyputt` re-validated to
  prove the default is backward compatible.
- `venues/witching-hour/venue.json`: 2 resources (one per location; the
  Classic/XXX/Combo course split is a package concept, not separate capacity),
  17 packages (4 rounds incl. the 15+ XXX course; Haunting Hutt + Scary City
  deals; Love at First Bite and Hungry Gilmore as `available: false`), 2 optional
  checkout add-ons. Prices from the public site, capacities/cadence placeholders
  — all flagged `TODO(verify)`.
- Gate: `npm run check` green at **421 tests** (was 405; +16 new).

### Gate 2 (DONE): horror theme + branded marketing site

- **Theme** (`venues/witching-hour/theme/`): self-hosted **Creepster** (OFL,
  Google Fonts v13 woff2, 28 KB) as the dripping display face + **Inter** for
  body; `tokens.css` is near-black (`--bg #07070c`) with neon green `#1aff3c`
  as the *only* action colour and hot-pink/purple/pumpkin secondary glows.
  **Sharp corners throughout** (`--radius: 0`) per Kenan. Deliberately unlike
  the repo's other mini-golf venue (lime/16px/Outfit) in concept, palette,
  motion and display font.
- **Marketing site** (`venues/witching-hour/site/`): Home, Pricing & Deals,
  Locations, Vouchers, Why Choose Us, Contact (+ Corporate Ghouls enquiry),
  Leaderboards, FAQ (+ pre-payment warnings), 404. Drifting fog/glow + neon
  motes, a flicker loading screen, reveal-on-scroll (hardened with a scroll
  sweep so a fast jump can't leave a section blank), full mobile menu. Footer
  credit **"Demo built by VenueSetup"** on every page.
- No photos (brief): every visual is CSS glow or an inline SVG motif. All DOM
  built via `createElement` — passes `static-rules` "frontend never turns data
  into markup". Prices/tiers come from the brief; the XXX round shows a "—"
  child cell and the two switched-off deals render greyed-out "currently
  unavailable". Reviews/leaderboards are clearly flagged demo data.
- Demo stubs (presentational for now; made **persistent** in a later gate):
  the Vouchers checkout issues a code client-side, and the Corporate Ghouls
  form shows an inline confirmation. `/app/` is a branded placeholder until the
  booking-flow gate.
- Gate: `npm run check` green at **421 tests** (design is venue-owned, D11.1, so
  the site adds no new tests); verified visually in a browser (hero, cards,
  pricing table, greyed deals, voucher code round-trip).

### Gate 3 (DONE): location-first booking flow app

- `venues/witching-hour/app/` (`index.html`, `app.css`, `booking-ui.js`) — the
  venue's own frontend driving the core headless controller (`/core-web/flow.js`
  + `client.js`). Order: **location → course/deal → date → time → players →
  (extras) → details → pay → confirmed**. The engine is package-first
  (availability + price are per-package), so the course/deal precedes the date —
  a faithful, bookable read of the brief's "location → date → time → tickets →
  course/deal". Recorded in BRIEF.md.
- Locations are a venue concept (engine has none): the two sites are the two
  resources, and a package belongs to a site by its key prefix (`bt_` Haunting
  Hutt, `wc_` Scary City). Course/deal step groups Courses vs Deals; the two
  `available:false` deals render greyed-out, POA and non-selectable (and the
  engine would refuse them anyway via `isSlotOfferable`).
- **XXX 15+ gate** (the real `min_age`): XXX offers Adult/Teen only (no child
  tier) and requires a "everyone is 15+" confirmation before Continue enables;
  Combo carries a softer advisory note. Advisory/UI-enforced, as decided.
- Live server quotes on every change (tickets, group size, add-ons); dev-token
  sign-in; 15-min hold + fake-payment (`/dev/simulate-payment`) + webhook-style
  confirmation. Resume-after-refresh and the single countdown come from the
  controller. Sticky cart, mobile bar, reduced-motion safe, all DOM via
  `createElement` (passes `static-rules`).
- Verified end-to-end against the real engine (`VENUE_SLUG=witching-hour node
  core/server.js`): booked a Classic round for 2 adults + 1 child + a cocktail,
  $58.00 incl. GST, confirmed with a ref; and the XXX age gate blocks/clears
  correctly. `npm run check` green at **421 tests**.

### Gate 4 (DONE): faked-but-persistent enquiry inbox + voucher shop

- **Venue-layer store** (`site/js/store.js`, `window.WHStore`): corporate
  enquiries and issued vouchers persist in `localStorage`, shared across the
  site's same-origin pages. Deliberately NOT the core bookings DB; no core
  change. Every read/write is wrapped and falls back to an in-memory store when
  storage is blocked (private window).
- **Contact form** (`site/js/contact.js`) now writes the enquiry to the store
  (status `new`) and links to the inbox. **Voucher shop** (`site/js/vouchers.js`)
  persists the purchase; the voucher code now comes from the store so the code
  shown is the code stored.
- **Back Office page** (`site/office.html`, `site/js/office.js`): the faked
  side of the system — an enquiry inbox with an editable status control
  (new → quoted → confirmed, persisted), the list of issued vouchers (code +
  amount + recipient), live counts, a link out to the real core admin
  (`/admin`) for bookings + the one calendar, and a "clear demo data" button.
  Reachable from a discreet footer link; all DOM via `createElement`.
- Verified end-to-end in a browser: submitted a corporate enquiry (lands in the
  inbox as "new"), changed it to "quoted" (persists across reload), and bought a
  voucher (code `WH-…` issued, stored, and shown identically). `npm run check`
  green at **421 tests**.

### Gate 5 (DONE): location label on admin bookings (generic core change)

- **Core, additive and generic** (no venue names — hard rule 1): `/admin/config`
  now exposes the venue's `resources` (key → name) and each package's
  `resource_keys` (the resource[s] its `consumes` occupies, deduped). A test in
  `admin-dashboard-http.test.js` asserts both.
- **Shared admin** (`core/web/admin/admin.js`): a **Resource** column in the
  bookings list and a Resource row in the booking detail, shown **only when the
  venue has more than one resource**. Single-resource venues (wellyputt, rebound,
  wonderworld) have exactly one, so their admin is unchanged. The label is
  whatever the venue named the resource — for witching-hour that reads as the
  location ("Brewtown, Upper Hutt" / "Wellington City, Te Aro").
- Verified in the running admin: bt_classic / bt_combo bookings show "Brewtown,
  Upper Hutt"; packages not in this venue's config fall back to "—". `npm run
  check` green at **421 tests**.

### Gate 6 (DONE): seeded demo bookings across both locations

- Ran the venue-agnostic `scripts/seed.mjs` (goes through `createBooking`, hard
  rule 2) for `VENUE_SLUG=witching-hour`: **527 bookings over 14 days** across
  both sites (493 paid, 34 unpaid holds, 2 cancelled, 2 no-shows, a maintenance
  block; 13 refused on real capacity). Verified in admin: the bookings list is
  busy across **Brewtown, Upper Hutt** and **Wellington City, Te Aro**, the
  Resource column populated throughout.
- NOTE: the shared dev DB still holds leftover bookings from earlier venue runs
  (they show the package key + "—" in the resource column on deeper pages). A
  `node scripts/seed.mjs --clean --days=14` wipes those and reseeds a pristine
  fortnight — not run here because `--clean` is a destructive local DB wipe that
  needs explicit sign-off.

### Demo run sheet

Start the engine: `VENUE_SLUG=witching-hour node core/server.js`. Site at `/`,
booking flow at `/app/`, faked Back Office (enquiries + vouchers) at
`/office.html`, real admin (bookings + one calendar, Resource = location) at
`/admin` (dev staff token). Everything is fake data / fake payments; footer
credit "Demo built by VenueSetup" on every page. All `TODO(verify)` items for
turning the mock into the real thing are in `venues/witching-hour/BRIEF.md`.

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

