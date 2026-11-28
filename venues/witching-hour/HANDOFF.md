# The Witching Hour — session handoff

**For a fresh Claude Code session on a new machine.** Read this first, then
`STATUS.md` (repo root, Phase 12) and `venues/witching-hour/BRIEF.md` (the
venue's source of truth). Written 2026-11-28.

---

## 1. What this is (30 seconds)

A **clickable sales-demo mock** of a custom booking system for **The Witching
Hour** — campy glow-in-the-dark haunted mini golf, **two locations** in the
Wellington region (Haunting Hutt @ Brewtown, Upper Hutt; Scary City @ Te Aro).
Built for a video call with owner **Clay** to show what VenueSetup would build.

- It is a **mock**: fake data, fake payments, fake notifications, no real auth.
- It is a **booking-core venue** (`venues/witching-hour/`), running on the real
  headless engine locally — NOT a static site. Decided with Kenan.
- Footer on every page: **"Demo built by VenueSetup"**.
- Everything unconfirmed with Clay is marked `TODO(verify)` in `BRIEF.md` and in
  `venue.json`'s `todo` array (prices, capacities, age rules, GST, contact).

## 2. Current state

- **Branch:** `witching-hour-demo`. Working tree is clean; everything is
  committed. **There is NO git remote** — the code exists only on the old PC's
  local repo, so it must be physically transferred (see §6).
- **Latest commit:** `e90be23` (custom themed calendar). Recent history:
  - `e90be23` custom themed calendar for the booking date picker
  - `c06404b` fix oversized card icons
  - `ca343da` photos on the pricing page and booking app
  - `4ddf0ec` integrate real venue photos (AVIF→WebP)
  - `b04555c` revenue-trend + peak-occupancy dashboard tiles
  - `220e959` bento back-office dashboard
  - `991089b` gate 6: seeded demo bookings
  - `b044306` gate 5: resource/location label on admin bookings
  - `adcb981` fix black-on-black button text
  - `e8b0628` contrast/legibility pass
  - `5dfd531` gate 4: faked-but-persistent enquiry inbox + voucher shop
  - `98f465d` gate 3: location-first booking flow app
  - `3f4a468` gate 2: horror theme + marketing site
  - `27fb5e8` gate 1: core available + min_age fields, venue config
- **`npm run check` is green at 421 tests** as of the last commit. Keep it that
  way — it's the gate (syntax, config validation, secret scan, npm audit, the
  whole test suite against real Postgres).
- **NOTE:** `STATUS.md` was last updated through gate 6 ("DEMO READY"); the
  dashboard, CEO tiles, photos, and calendar (commits after `991089b`) are NOT
  yet reflected there. This file is the up-to-date record. Updating STATUS.md to
  match is a reasonable first housekeeping task.

## 3. What's been built (full feature list)

### Core changes (the ONLY things touching `core/` — all generic, config-driven, tested; every existing venue proven byte-identical)
1. `packages[].available: boolean` (default true). When false the engine refuses
   to offer/book it (one guard in `core/modules/catalogue/availability.js`
   `isSlotOfferable`); served to public config flagged so the UI greys it out.
2. `packages[].min_age: integer` (optional). Carried to public config; advisory
   / UI-enforced (a guest's age isn't part of a booking), not an engine block.
3. `/admin/config` now exposes the venue's `resources` (`key`, `name`,
   `capacity`) and each package's `resource_keys` (deduped from `consumes`).
4. Shared admin (`core/web/admin/admin.js`): a **"Resource" column** in the
   bookings list + a Resource row in the booking detail, shown **only when the
   venue has >1 resource** — so single-resource venues (wellyputt, rebound,
   wonderworld) are unchanged. The value is the resource name, which for this
   venue reads as the location. Tests added in
   `tests/integration/admin-dashboard-http.test.js`.

### Venue layer (`venues/witching-hour/`, NO core change)
- **`venue.json`** — 2 resources (one per location; the Classic/XXX/Combo course
  split is a package concept, not separate capacity). 17 packages: 4 rounds incl.
  the **15+ XXX** course (`min_age:15`, no child tier) and Combo; the Haunting
  Hutt + Scary City deals with time windows; **Love at First Bite** and **Hungry
  Gilmore** as `available:false` to show the toggle. Prices from the public site,
  capacities/cadence are placeholders — all `TODO(verify)`.
- **`theme/`** — self-hosted **Creepster** (OFL woff2, display) + **Inter** (body),
  `tokens.css`: near-black `#07070c`, neon green `#1aff3c` as the only action
  colour, hot-pink/purple/pumpkin glows, **sharp corners** (`--radius:0`, Kenan's
  call). Deliberately unlike the other mini-golf venue.
- **`site/`** — marketing site: Home, Pricing & Deals, Locations, Vouchers, Why
  Choose Us, Contact (+ Corporate Ghouls enquiry form), Leaderboards, FAQ (+ the
  brief's pre-payment warnings), 404. Fog/glow + neon motes, flicker loader,
  reveal-on-scroll (hardened against fast scroll), mobile menu.
- **Real photos** — Clay's 7 photos converted AVIF→WebP (ffmpeg) into
  `site/assets/img/` (~388 KB): hero sits on glow-green skulls; a neon-clown
  atmosphere band; audience cards lead with family/couple/group shots; location
  cards use skull shelf + cave hole; Why-Us + pricing + booking app also use
  them; confirmation screen ends with a 3-hole "what you're in for" strip. All
  behind dark/neon washes so text stays readable.
- **Booking flow app** (`app/booking-ui.js`) — the venue's own frontend driving
  the core headless controller (`/core-web/flow.js` + `client.js`). Order:
  **location → course/deal → date → time → players → (extras) → details → fake
  pay → confirmed**. Locations mapped by key prefix (`bt_`=Haunting Hutt,
  `wc_`=Scary City). Greyed-out unavailable deals. **XXX 15+ gate** (Adult/Teen
  only, a required "everyone is 15+" confirm). Live server quotes; dev-token
  sign-in; 15-min hold + `/dev/simulate-payment` + webhook-style confirm. A
  **custom themed calendar** replaces the native date input (past dates + closed
  weekdays greyed; selected day fills neon).
- **Faked-but-persistent** enquiries + vouchers (`site/js/store.js`,
  `window.WHStore`, localStorage; NOT the core DB). Contact form writes an
  enquiry; voucher checkout persists an issued code.
- **Back Office dashboard** (`site/office.html` + `office.js` + `office.css`) — a
  **staff-gated bento dashboard**. Real bookings come from the admin API
  (paginated); corporate enquiries + passes from `WHStore`. Tiles: revenue
  booked / bookings / guests ahead / owing; **revenue trend** sparkline
  (this-week vs next-week); the week ahead; **upcoming by site**; **peak
  occupancy by site** (concurrency sweep vs resource capacity); top sellers;
  needs-attention; upcoming-bookings ledger; corporate pipeline (editable
  new→quoted→confirmed); passes sold. Reachable from a discreet footer link.

## 4. Run it on the new PC (the "first 10 minutes")

Prereqs: **Node 24+** (old PC used v24.16.0, npm 11.13.0) and **PostgreSQL**
(native, no Docker needed — see the memory/`project_booking_core_build` context).

```bash
# in the repo root (C:\Users\Admin\booking-core on the old PC)
npm install
# recreate .env from the template (see §5), create the Postgres DBs + roles,
# then:
npm run migrate            # forward-only; uses MIGRATE_DATABASE_URL (owner role)
VENUE_SLUG=witching-hour node scripts/seed.mjs --clean --days=14   # demo data, both sites
VENUE_SLUG=witching-hour node core/server.js                       # start the server
```

Then open:
- **Site** → http://localhost:3000/
- **Booking flow** → http://localhost:3000/app/
- **Back Office** (staff-gated) → http://localhost:3000/office.html
- **Core admin** → http://localhost:3000/admin

Dev **staff access key** (for both `/office.html` and `/admin`) — a base64 dev
token, since `AUTH_ADAPTER=dev` locally:
```
eyJ1aWQiOiJkZXYtc3RhZmYiLCJlbWFpbCI6InN0YWZmQGRlbW8udGVzdCIsInJvbGUiOiJzdGFmZiJ9
```
(regenerate with: `node -e "process.stdout.write(Buffer.from(JSON.stringify({uid:'dev-staff',email:'staff@demo.test',role:'staff'})).toString('base64'))"`)

`npm run check` must stay green before any commit.

## 5. `.env` (secrets — gitignored, do NOT commit; recreate on the new PC)

`.env` is gitignored and never transferred. Copy `.env.example` → `.env` and
fill it. For this LOCAL demo the important ones are:
- `NODE_ENV=development`, `PORT=3000`, `VENUE_SLUG=witching-hour` (or pass it
  inline as above), `LOG_LEVEL=info`
- `AUTH_ADAPTER=dev`, `PAYMENTS_ADAPTER=fake`, `NOTIFY_ADAPTER` fake — the dev/
  fake adapters refuse to boot when `NODE_ENV=production` (hard rule 7).
- `DATABASE_URL` (app role), `MIGRATE_DATABASE_URL` (owner role),
  `APP_DB_PASSWORD`, `TEST_DATABASE_URL`, `TEST_MIGRATE_DATABASE_URL` — Postgres
  connection strings for the dev DB and the test DB (tests need real Postgres).
- Everything else (Firebase, Stripe, Twilio, SMTP, Turnstile, backup keys) can
  stay as placeholders for the mock — they're only exercised by fakes here.

## 6. Transferring the repo to the new PC (no remote exists)

Everything is committed on `witching-hour-demo` but only locally. Options, pick one:
1. **Push to a new private remote** (cleanest): on the old PC create a private
   GitHub repo and `git push -u origin --all && git push --tags`, then clone on
   the new PC. (Kenan's call — the repo has never been pushed anywhere.)
2. **git bundle:** `git bundle create witching-hour.bundle --all` on the old PC,
   copy the single file over, `git clone witching-hour.bundle booking-core` on
   the new PC.
3. **Zip the folder** (simplest): zip `C:\Users\Admin\booking-core` EXCLUDING
   `node_modules`, `.env`, and ideally `.claude/`; unzip on the new PC; run
   `npm install`.

What does NOT transfer and must be set up fresh on the new PC: `node_modules`
(`npm install`), `.env` (recreate, §5), the **Postgres database** (recreate +
`migrate` + `seed`), and Claude's own per-machine memory (which is why this file
exists in the repo). The committed WebP photos DO transfer with the repo; Clay's
original AVIFs are on the old PC's Desktop (`witchinghourpics/`) if you need to
re-convert.

## 7. What's left / possible next work

- **TODO(verify) list** — the real blockers before this is anything but a mock
  live in `BRIEF.md` §10 and `venue.json`'s `todo`: contact email/phone, GST
  status+number, resource capacities, slot cadence vs "last game 30 min before
  close", all prices, the XXX/Combo age rule, refund/cancellation policy,
  Corporate Ghouls pricing.
- **Housekeeping:** bring `STATUS.md` up to date (it stops at gate 6).
- **Known deferred idea:** a temporary **public tunnel** (cloudflared) so Clay
  can open the demo from anywhere was requested but **blocked by the machine's
  auto-mode guards** ("External Ingress Tunnel", and self-modifying the
  permission rule is blocked as "Self-Modification"). If wanted, Kenan runs it
  himself: `npx -y cloudflared tunnel --url http://localhost:3000`, or adds a
  Bash allow-rule and reloads. On the same Wi-Fi, the LAN IP + `:3000` also works
  (allow Windows Firewall for Node on 3000).
- Possible polish the user may ask for next: more exec dashboard views
  (conversion, cancellations), more photo placements, etc.

## 8. Rules the next session MUST honour (from `CLAUDE.md`)

1. **Never put venue logic or names in `core/`** — enforced by
   `tests/regression/no-venue-names-in-core.test.js` and the bundle-isolation
   test. All witching-hour specifics live under `venues/witching-hour/`.
2. **Every booking goes through `createBooking()`** (`core/modules/booking/`).
3. All date/time via `core/lib/time.js`; money is integer cents; prices come
   from the pure `price()` function (client never supplies a price).
4. **Frontend never turns data into markup** — build DOM with `createElement`
   (the venue JS uses `WH.h` / `el` helpers); no `innerHTML`, no inline handlers,
   no inline `<script>`, `target=_blank` needs `rel=noopener`
   (`tests/security/static-rules.test.js`). CSP: images/scripts/fonts are
   same-origin only (`imgSrc 'self'`, no third-party font CDN).
5. **Run `npm run check` before committing** — it must pass end to end.
6. Edit files as UTF-8; on Windows the LF→CRLF git warnings are harmless.
7. Each venue's UI must be unique to that company (`npm run check` enforces).
8. This is a demo mock — invent no venue facts; use `TODO(verify)` and record it.

## 9. Handy facts / gotchas

- The dev shared Postgres DB can accumulate bookings from OTHER venues' runs
  (they show `—` in the Resource column). `seed.mjs --clean` wipes + reseeds a
  pristine fortnight (it's a destructive local-DB wipe, so it needs an explicit
  go-ahead; on a clean/throwaway DB it's fine).
- Seeding produces ~525 bookings over 14 days across both sites; "today" can read
  0 in the evening because seeded same-day slots have passed — the week ahead is
  full regardless.
- Photo conversion used ffmpeg (`ffmpeg -i in.avif -c:v libwebp -quality 82
  out.webp`); the previous PC had ffmpeg but not magick/sharp/cwebp.
- Attribution on commits here: `Co-Authored-By: Claude Opus 4.8
  <noreply@anthropic.com>` (per the session reminder; follow whatever the new
  session's reminder says).
