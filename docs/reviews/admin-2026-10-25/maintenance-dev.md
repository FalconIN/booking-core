# Booking Core shared admin: maintenance review (WellyPutt build)

**Bottom line:** The engine mostly behaves. The demo problems come from the shared dev database plus a calendar and overview that misread the data. The real production risks are that nothing stops two venues sharing one database, refunds aren't atomic, and most money actions have no preview.

## 1. Why Wonder World bookings show in WellyPutt's admin

- **Cause:** one shared dev database with no venue column. It's not a seed bug and not a missing filter in the intended design.
  - Each process runs one venue (`VENUE_SLUG`) against one `DATABASE_URL` (`core/server.js:157-160`). So the design is one database per venue.
  - No admin query filters by venue, and the schema has nothing to filter on (`routes/admin.js:54-92, 180-189, 253`; `reports.js:333, 393`; `blocks.js:299-302`).
  - The dev database `booking_dev` is shared (`STATUS.md:5`), and STATUS.md admits Wonder World rows live in it (`STATUS.md:359-361`).
  - The "Demo Cam/Dana/Eli" names come from `seed.mjs:31,62`, so the seed was also run with `VENUE_SLUG=wonderworld` against the same database. The seed has no `--clean` (`STATUS.md:153`).
- **Production:** safe only if every deploy gets its own database, and nothing enforces that. `deploy.sh` isn't in the pack, so per-venue database setup is **unverified**. If two venues ever share a database:
  - customer details leak between venues (Customers tab and exports)
  - staff could refund or cancel another venue's bookings
  - a whole-venue block (`resource_key` NULL) closes every venue (`blocks.js:1-3`)
  - revenue figures mix
  - Fix: store the venue's slug in the database and refuse to boot if it doesn't match `VENUE_SLUG`.
- **Demo:** use a fresh `booking_wellyputt` database: migrate, seed with `VENUE_SLUG=wellyputt`. Today the leak inflates the overview's "$2,983 taken" and "$11,498 owed" (shot 01), and the calendar's peak counts (shot 06 shows 27/40 = 25 private + 2 Wonder World).

## 2. Exclusivity and capacity overlaps

- **Private sessions:** not an engine bug as far as the evidence goes.
  - The seed goes through `listAvailability` and `createBooking` (`seed.mjs:59, 64`), so it doesn't bypass the engine.
  - Every overlap in shots 04 and 06 is a private session next to a Wonder World `whole_venue_hire` booking (Mon 26, Tue 27 and Sun 1 at 17:00). Those use Wonder World's resources, so WellyPutt's capacity check never sees them.
  - WellyPutt-to-WellyPutt pairs respect the 15-minute buffers (e.g. Thu 15:30 private, then 18:15 round).
  - `capacity.js` isn't in the pack, so the exclusive rule itself is **unverified**.
- **Maintenance block:** real behaviour. Creating a block never checks existing bookings (`blocks.js:7-14`, `routes/admin.js:396-404`). The audit log shows the block was created at 12:22, after the seeded bookings (shot 15). It covers 14:00-17:00 on Tue 27 and overlaps two private sessions. The UI gives no warning (`admin.js:616-623`).
- **Display bugs that cause false impressions:**
  - Peak and calendar logic ignore exclusive "all" consumption and buffers, so a private session reads 25/40 instead of full (`admin.js:873-885`).
  - The calendar draws cancelled and expired bookings in lanes unless you filter them out (`admin.js:509`).

## 3. Payment state on 8B4VSA

- The money is right: $99 total, $24.75 manual deposit paid. The stored `payment_status` is just wrong: it shows "processing".
- `payment_status` is a stored column, not worked out from the payments ledger. It also has no value for "deposit paid" (the allowed list is at `routes/admin.js:167`), so a part-paid booking can't be shown correctly.
- Where "processing" was set is in the payments module, which isn't in the pack: **unverified**.
- Knock-on effect: "Needs you" only picks up `unpaid` and `failed` (`routes/admin.js:68`), so this booking is invisible there.
- The pill is right only because `bookingTone` uses the cents (`admin.js:116`). The Payment column shows the raw status.

## 4. admin.js code health

- **XSS:** good. The DOM builder sets text with `textContent` and never builds HTML strings (`admin.js:26-45`).
- **Stale responses:** no sequence guard. Fast ‹ › stepping through the calendar can render an older range last (`admin.js:1012-1028, 506`). Rebound had sequence guards (reference §14.6).
- **Error handling:**
  - Resend, Confirm, Arrived, Complete and No-show call `post()` with no catch. Failures are silent unhandled rejections (`admin.js:327-331`).
  - Block delete is the same, with no confirm at all (`admin.js:635`).
  - Sign-out is detected by matching the error text against a regex (`admin.js:1026, 1036`).
  - Error messages pile up because each failure appends another one (`admin.js:295, 590, 623`).
- **Staged previews for money actions:** not followed, except for cancel.
  - The "Confirm: X" second click is a confirm, not a preview.
  - Refund (340), manual payment (335, 337), move (338, which can charge or refund the price difference), anonymise (660) and block delete have no preview.
  - Payment method is a free-text box with the hint "cash | eftpos | bank_transfer" (334). Move takes typed YYYY-MM-DD and HH:MM (338).
  - The cancel preview reads "100%… $0.00 goes back" (shot 09).
- **Cancel isn't atomic:** the booking is cancelled, then the refund runs as a separate step (`routes/admin.js:335-338`). If the refund fails, the booking is cancelled but staff see an error.
- **Accessibility:**
  - The side panel doesn't move, trap or return focus (244-255).
  - Sortable table headers can't be reached by keyboard and have no `aria-sort` (173-178).
  - Action-form inputs have placeholders only, no labels (226-227).
  - Calendar state is shown by colour only (840).
- **Hard-coded values:**
  - `$` symbol and browser locale instead of venue config (75, 103).
  - Page size 50 hard-coded in the UI (567-568), matching the server default (`routes/admin.js:22`).
  - Calendar fallback hours duplicated on both sides (`admin.js:794-795`, `routes/admin.js:154`).
  - English weekday names (937).
- **Time zone:** closures use the browser's time zone, not the venue's (`admin.js:620`).
- **New booking form:** always sends `guests` and offers no tickets or Family Pass (583-587). That contradicts `seed.mjs:36-38`. Whether admin-made rounds are priced correctly is **unverified**.
- **Raw keys shown:** ticket key instead of name, and a camelCase `variantKey` read that never matches the snake_case API (313). Add-on keys are raw (319) even though `addonName` exists.

## 5. Gaps vs the Rebound reference

- Missing: Payments tab, Reviews, Year view, rows per resource with private hire shown as blocking every row, a slot-picker reschedule, a per-payment cancel plan ("Refunded automatically" vs "For you to refund yourself"), and a remembered calendar view.
- The overview's "6 of 40 places" compares a daily total with concurrent capacity (`admin.js:437-438`). "Every place is taken" has the same flaw (382), and the slot bars compare guests per start time, not guests on the course (419-420).
- The block form takes free-text `resource_key`, and the server doesn't check it or that from < to (`admin.js:625`, `routes/admin.js:398`).

## Top 8 issues by risk

| # | Issue | Tag | Evidence |
|---|---|---|---|
| 1 | Shared dev database mixes Wonder World data into the demo; nothing at boot checks the database belongs to this venue | MUST-FIX-BEFORE-DEMO (fresh DB); BEFORE-PRODUCTION (guard) | `server.js:158-160`, `STATUS.md:359` |
| 2 | Money actions have no staged preview and use raw text inputs (method, dates); move can silently charge or refund | MUST-FIX-BEFORE-DEMO | `admin.js:332-340` |
| 3 | Capacity display: exclusive sessions shown as 25/40; "of 40 places" is a daily total | MUST-FIX-BEFORE-DEMO | `admin.js:873-885, 437, 382` |
| 4 | `payment_status` has no deposit-paid value and goes stale (8B4VSA stuck on "processing") | BEFORE-PRODUCTION | `routes/admin.js:167, 68` |
| 5 | Cancel then refund isn't atomic; a refund failure leaves the booking cancelled with only an error shown | BEFORE-PRODUCTION | `routes/admin.js:335-338` |
| 6 | Blocks ignore existing bookings, accept any `resource_key`, and use the browser's time zone | BEFORE-PRODUCTION | `blocks.js:7-14`, `admin.js:620, 625` |
| 7 | Silent action failures, no stale-response guard, sign-out decided by matching error text | BEFORE-PRODUCTION | `admin.js:327-331, 635, 1012-1028` |
| 8 | Accessibility (panel focus, sortable headers, unlabelled inputs) plus hard-coded `$`, locale and page size | LATER | `admin.js:244-255, 173-178, 226, 75, 567` |