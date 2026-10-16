# Booking Core

A reusable booking platform: one shared `core/` (booking engine, pricing, payments, notifications, admin, ops) plus one folder per venue in `venues/<slug>/` (config, theme, bespoke site). Each venue's UI is unique to that business.

Read `STATUS.md` first, then `ARCHITECTURE.md`, `DECISIONS.md`, `RUNBOOK.md` (operating a venue), `ONBOARDING.md` (adding a venue) and `CLAUDE.md` (rules for contributors).

## Run it locally (Windows, macOS or Linux)

Needs Node 22+ and a local Postgres 16. No Docker required.

```bash
npm ci
cp .env.example .env            # then fill in your local database URLs/passwords
# create two databases, e.g. booking_dev and booking_test, and the roles described in .env.example
npm run migrate                  # dev database (owner role)
node scripts/migrate.mjs --test  # test database
node scripts/setup-db-roles.mjs  # sets the least-privilege app role password
node scripts/seed.mjs            # optional: fake demo bookings (refuses NODE_ENV=production)
npm start                        # web on http://localhost:3000
npm run worker                   # in a second terminal: expiry sweeper + notification sender
```

With the default dev adapters (`AUTH_ADAPTER=dev`, `PAYMENTS_ADAPTER=fake`, `NOTIFY_ADAPTER=fake`) no real service is contacted:

- `http://localhost:3000/` the venue's site (the active venue is `VENUE_SLUG`)
- `http://localhost:3000/app/` the booking flow (the test "Pay" button completes against the fake processor)
- `http://localhost:3000/admin/` the admin UI (paste a dev bearer token: base64 of `{"uid":"me","role":"admin"}`)

## Tests

```bash
npm run check     # the full gate: syntax, venue config, secret scan, themes, npm audit, all tests
npm test          # parallel suites, then browser tests serially (needs Chrome installed)
```

Tests use a real Postgres (`TEST_DATABASE_URL`, `TEST_MIGRATE_DATABASE_URL`); Stripe, Twilio, email and auth use fakes.
