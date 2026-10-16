# CLAUDE.md: rules for working in this repo

Reusable booking platform: one `core/` shared by every venue, plus `venues/<slug>/` for each business. Read `STATUS.md` first, then `ARCHITECTURE.md`/`DECISIONS.md` as needed. Each module has its own `CLAUDE.md`.

## Hard rules

1. **Never put venue logic or names in core.** Venue specifics live in `venues/<slug>/` (config, theme, site). `tests/regression/no-venue-names-in-core.test.js` enforces it.
2. **Every booking is created through `createBooking()`** in `core/modules/booking/index.js` (web, admin and import all use it). No other code inserts into `bookings` or `booking_consumption`.
3. **All date/time logic goes through `core/lib/time.js`** (venue timezone, injectable clock). Never use `Date` arithmetic for slots. DATE columns come back as `'YYYY-MM-DD'` strings (see `core/lib/db.js`).
4. **Money is integer cents.** Prices come from the pure `price()` function; the client never supplies a price. Money paths need tests (concurrency, replays, refunds never exceed paid).
5. **Modules own their tables.** Cross-module writes go through the owning module's exported functions. `payments` calls into `booking`, never the reverse.
6. **The router factory is the only way to register a route** and refuses a route with no declared auth tier. Roles come from verified token claims only, never from request bodies.
7. **Secrets stay in `.env`** (never committed, never logged). Dev auth and the fake payments/notify adapters refuse to boot in production.
8. **No hard-coded hosts or IPs** (`no-hardcoded-hosts` test). Loopback only.
9. **Each venue's UI must be unique to that company.** Never copy or recolour another venue's theme or site; `npm run check` enforces unique concept, layout, signature, motion and display font.

## Working agreements

- Work in the repo and deploy via tagged releases (`scripts/deploy.sh`). **Never edit a live server by hand; back up before touching anything live.**
- Run `npm run check` before committing (syntax, config validation, themes, `npm audit`, the whole test suite against real Postgres). It must pass end to end.
- Tests use real Postgres (`TEST_DATABASE_URL`, `TEST_MIGRATE_DATABASE_URL`); no in-memory fake DB. Fakes exist for Stripe, Twilio/email and auth. Give test data unique keys (suffix with a random id) so runs and parallel files never collide.
- Migrations are forward-only and must keep the previous release working (expand/contract).
- Do not invent venue facts (prices, hours, copy). Use `TODO` and record it.
- Record non-obvious decisions in `DECISIONS.md`; update `STATUS.md` at each phase gate.
- Edit files as UTF-8. On Windows, pass `encoding='utf-8'` explicitly when scripting file edits, or non-ASCII characters get corrupted.

## Commands

`npm test` all tests · `npm run test:unit|integration|regression` · `npm run check` full gate · `npm run migrate` (owner role) · `node scripts/theme-contrast.mjs` · `node scripts/new-venue.mjs <slug> --name=...` · `node scripts/bundle.mjs --venue=<slug>` · `node scripts/import-bookings.mjs --file=... --map=...` (dry-run default) · `node scripts/seed.mjs` (never in production).
