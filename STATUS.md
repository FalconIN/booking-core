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

## Phase 1: Foundation — not started

- [ ] Repo scaffolding per BUILD.md §4 (directories: `core/{api,lib,modules/*,web,db/migrations}`, `venues/{wonderworld,rebound,_template}`, `scripts/`, `tests/{unit,integration,regression,security,e2e}`).
- [ ] `package.json` (ESM, allowed deps only, `engines`, `npm run check`/`npm test` scripts).
- [ ] `docker-compose.yml` (Postgres only; optional convenience, not a dependency — D1.1).
- [ ] `.env.example` (every variable commented) + real `.env` created locally from it with placeholders (Kenan fills in secrets).
- [ ] `.gitignore` (`.env` from the first commit, `node_modules`, etc.).
- [ ] `core/lib/config.js` — zod schema + loader + `config_hash`.
- [ ] `core/lib/db.js` — pg pool, two-role awareness.
- [ ] Migration runner (~60 lines) + `0001_init.sql` (every table in BUILD.md §6).
- [ ] `core/lib/time.js` (Luxon-backed, controllable "now").
- [ ] `core/lib/money.js`.
- [ ] `core/lib/errors.js`, `core/lib/log.js` (pino + redaction), `core/lib/ids.js`.
- [ ] Router factory with full pipeline (request-id, helmet, body-size limit, rate limit, auth, validation, handler) — routes without a declared auth tier cannot register.
- [ ] Auth adapters: Firebase + Dev, with production guard.
- [ ] `/health`, `server.js`, `worker.js` skeletons.
- [ ] Gate: boots against local Postgres (`booking_dev`), `/health` returns `ok`, config validation tests pass, pipeline tests pass, `dev-auth-refuses-production-boot` passes.
- [ ] Commit `phase 1: foundation`.

## Phase 2: Catalogue and pricing — not started

- [ ] Config capabilities per §7 fully supported in schema.
- [ ] `price()` pure function + table-driven tests (flat, per_guest, per_child_plus_adult, minimums, variant deltas, split selections, arrival exclusion, GST in/exclusive, rounding).
- [ ] `isSlotOfferable()` pure function + tests.
- [ ] Gate: full pricing/availability test matrix green; groundwork for `pricing-snapshot-immune-to-config-change`.
- [ ] Commit `phase 2: catalogue and pricing`.

## Phase 3: Booking engine — not started

- [ ] `createBooking()` single entry point, capacity + advisory locks, holds, lazy expiry, sweeper, state machine (`transition()`), idempotency, rate-limit-with-resume, admin-create path.
- [ ] Regression tests: bugs 1, 2, 3, 6, 14, 15, 16, 20.
- [ ] 50-parallel-request concurrency test, run in a loop with zero flakes.
- [ ] Commit `phase 3: booking engine`.

## Phase 4: Payments — not started

- [ ] Stripe adapter + fake, intents, webhooks, refunds, adjustments, Afterpay eligibility, late-payment path, description/metadata-follows-state.
- [ ] Regression tests: bugs 4, 5, 10, 11, 19, plus `refund-never-exceeds-paid`.
- [ ] Commit `phase 4: payments`.

## Phase 5: Notifications — not started

- [ ] Outbox, adapters (twilio/email/fake), templates + boot validation, reminders, status callbacks.
- [ ] `outbox-dedupe-no-duplicate-sends`, retry/failure tests, notification-failure-never-blocks-booking.
- [ ] Commit `phase 5: notifications`.

## Phase 6: Edit, move, cancel — not started

- [ ] Customer edit/reschedule, admin move, cancel (customer + admin), refund policy, audit trail.
- [ ] Regression tests: bugs 12, 13.
- [ ] Commit `phase 6: edit move cancel`.

## Phase 7: Admin API and UI — not started

- [ ] Today overview, bookings table, booking detail/actions, create booking, blocks, customers, reports (run sheet, food prep, revenue), audit log viewer.
- [ ] Regression tests: bugs 8, 9; role tests (staff vs admin); `ownership-idor-all-customer-routes`.
- [ ] Commit `phase 7: admin`.

## Phase 8: Customer UI, interaction and sites — not started

- [ ] Shared booking flow + countdown module + `core/web/ui/` helpers.
- [ ] Theme system (`clay`, `plain`), contrast script, anti-sameness check.
- [ ] Wonder World `DESIGN.md` — **three directions written, stop for Kenan's pick before building.**
- [ ] Wonder World site built from chosen direction.
- [ ] Section 11.5 screenshots (390/768/1440) + interaction tests + performance budget recorded.
- [ ] Regression test: bug 7 (`timer-single-source`).
- [ ] Commit `phase 8: customer ui and sites`.

## Phase 9: Ops, import, tooling — not started

- [ ] Backup/restore scripts, deploy/rollback scripts (written, syntax-checked, never executed), bundle script, venue scaffold script, CSV import, `RUNBOOK.md`, `ONBOARDING.md`.
- [ ] Regression tests: bugs 17, 18; `bundle-contains-no-other-venue`; import dry-run test.
- [ ] Commit `phase 9: ops import tooling`.

## Phase 10: Hardening and handover — not started

- [ ] Security self-review against §10 checklist, gaps fixed.
- [ ] Full regression suite from §9 green.
- [ ] `RUNBOOK.md`, `ONBOARDING.md`, root `CLAUDE.md` finalized.
- [ ] `npm run check` green from a clean checkout.
- [ ] Commit `phase 10: hardening and handover`.
- [ ] Final report delivered per BUILD.md §16.

---

## Open items / blockers

- None currently. Waiting on nothing to proceed with Phase 0 gate check and commit.

## Known TODO(verify) items (growing list, see also DECISIONS.md)

- All Wonder World Westgate package names, prices, exact availability windows, add-on variants/prices (no `reference/www` present — BUILD.md forbids inventing these).
- Afterpay NZ/NZD eligibility, min/max amounts — must be checked against current Stripe docs in Phase 4 (`source-driven-development`).
- Rebound venue has no brand direction yet — uses `plain` theme placeholder until Kenan provides one (BUILD.md §11.4).
