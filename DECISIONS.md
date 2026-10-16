# DECISIONS.md: Booking Core

Every divergence from `BUILD.md`, every assumption made because `reference/www` does not exist, and every "safest simplest option" choice taken instead of stopping to ask, with a one-line reason. Newest entries at the bottom of each section's list.

## 0. Reference material

- **D0.1** `./reference/www/` does not exist in this repo. Building from `BUILD.md` alone. Every WWW-specific fact that brief marks `TODO(verify)` (prices, exact windows, exact package list, add-on variants and prices) stays `TODO(verify)` in `venues/wonderworld/venue.json` rather than being invented. *Reason: BUILD.md 0 explicitly forbids inventing prices/policy wording; §18 note "never invent, leave TODO".*

## 1. Environment and tooling (from Kenan's setup notes, pre-Phase-0)

- **D1.1** Dev/test Postgres is native (installed directly on Windows, v16.15), not Docker-provided, on `localhost:5432`, user `postgres`, databases `booking_dev` / `booking_test`. `docker-compose.yml` is still written per BUILD.md §3/§4 for parity with the eventual Ubuntu/PM2 production target and for anyone who prefers it, but nothing in `package.json` scripts or the test runner requires Docker to be running. *Reason: explicit instruction.*
- **D1.2** Node runtime observed is v24.16.0, not the "Node.js 22 LTS" named in BUILD.md §3. Targeting the installed v24 for local dev; `package.json` `engines` will state `>=22` rather than pinning to 22, since the code uses no 22-specific-and-not-24 feature. Production target host (Ubuntu 24.04) pins its own Node version per the runbook, independent of this dev machine. *Reason: brief's stop conditions don't cover "wrong Node version installed locally"; safest simplest option is to target a version range that's compatible with both.*
- **D1.3** `.env` is created from `.env.example` with placeholder values only. Kenan fills in the real Postgres password and any provider keys directly in `.env` himself. Per BUILD.md §0 and his explicit instruction, Claude never reads `.env`, never asks for secret values in chat, and never writes a real secret into any tracked file. *Reason: explicit instruction + BUILD.md §0 "never read or print `.env`".*

## 2. Stack choices within allowed dependencies

(Populated as Phase 1 makes concrete choices — e.g. exact zod version pinning, migration runner shape, event bus implementation. Each gets its own entry here when decided.)

## 3. Schema / config divergences

(Populated as Phase 1–2 implementation surfaces any place the zod schema needed a decision not spelled out verbatim in BUILD.md §7, e.g. exact shape of per-day availability overrides.)

## 4. Safest-simplest-option log

(Every time a §0 "stop condition" did *not* apply but a judgment call was still needed, the call and reason go here, in phase order, as phases proceed.)
