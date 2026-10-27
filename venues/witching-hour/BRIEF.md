# The Witching Hour — venue brief (source of truth for this venue)

**Status: DRAFT, awaiting Kenan's sign-off. No `venue.json`, `site/` or `app/` built yet.**

A clickable demo of a custom booking system for **The Witching Hour** — campy family-friendly
glow-in-the-dark haunted mini golf, two locations in the Wellington region. Built for a video
call with the owner (Clay) to show what VenueSetup would build, then discuss terms.

It is a **mock**: fake data, fake payments, fake notifications, no real auth. It must look and
feel like the Witching Hour brand, as if it were already their site. Footer credit on every
page: **"Demo built by VenueSetup"**.

Pitch angle: they currently use Timely (a hair/beauty tool) which doesn't understand group
sizes, packages, time-restricted deals, two sites or corporate hires, and sends corporate
enquiries to email. This shows all of that solved in one system.

Source material (public, for reference only — do NOT copy their photos): thewitchinghour.co.nz.

---

## 1. How it's being built (decided with Kenan, 2026-10-27)

- **A booking-core venue**, built like the repo's existing mini-golf venue: real headless
  engine, shared admin, seeded Postgres, run locally and screen-shared for Clay's call. This is
  the real "reuse the existing base." It is **not** a static Netlify-drop bundle — the demo the brief describes
  (seeded admin, one calendar, cancel/edit) is the server engine; a static mock would throw it
  all away and hand-fake every screen. (Flagged the brief's static-deploy line; Kenan chose the
  engine.)
- **Mix on the two missing concepts:**
  - **Real config** (small, additive, generic core changes with tests proving existing venues
    unchanged): time-restricted **deal windows** (already supported), a per-package **15+ age
    gate**, and an **"unavailable" toggle** on a package.
  - **Faked at the venue layer** (demo-only, no core change): the **corporate enquiry inbox**
    and the **voucher / gift-card checkout**.
- Work on branch `witching-hour-demo`. Stop for review at each scope area, per the usual
  phase-gate workflow.

### Core changes this needs (the only things touching `core/`)

All additive, config-driven, and each will ship with a test that every existing venue
(every existing venue) is byte-for-byte unchanged:

1. `packages[].available: boolean` (default `true`) — when `false`, the package is served in
   public config with an `unavailable` flag so the venue app can show it greyed-out. Models
   "Love at First Bite" / "Hungry Gilmore".
2. `packages[].min_age: integer` (optional) — carried through to public config; the venue app
   enforces/ warns. Models the XXX course (15+).
3. Everything else (locations, enquiries, vouchers, leaderboards) stays out of core.

**Open question for Kenan:** are 1 and 2 OK as real core config fields? They're generic (any
venue could use an age limit or hide a package), but they do touch `core/lib/config.js` and the
public-config shaper. The alternative is to fake both in the venue app too. My recommendation:
make them real (they're cheap and genuinely generic); fake only enquiries + vouchers.

---

## 2. Venue basics

| Field | Value |
|---|---|
| Name | The Witching Hour |
| Slug | `witching-hour` |
| Timezone | Pacific/Auckland |
| Currency / locale | NZD / en-NZ |
| GST | `TODO(verify)` — assuming registered, prices GST-inclusive, number TODO |
| Contact email / phone | `TODO(verify)` — not in brief |
| Domains | thewitchinghour.co.nz (`TODO(verify)`) |

### Two locations

booking-core has no first-class "location" concept, so locations are modelled as **resources**
plus **location-tagged packages**, handled in the venue app (zero core change):

- **Brewtown, Upper Hutt** — Unit 30, 23 Blenheim St, Maidstone. Two courses:
  - `brewtown_classic` — Classic (super-natural: witches, spiders, skeletons; family friendly)
  - `brewtown_xxx` — XXX (dark/grim: zombies, clowns, catacombs; **15+ only**)
  - Combo = both courses (26 holes), consumes both resources.
- **Wellington City, Te Aro** — 7 Forresters Lane, off Tory St. One course, 13 haunted holes:
  - `wgtn_city` — the single Wellington course.

**Capacities are placeholders** (`TODO(verify)`): Brewtown Classic 24, XXX 24, Wellington 20
concurrent players.

**Admin consequence (flagged):** the shared admin shows **one combined calendar across both
locations** (satisfies "one single calendar"), and each booking's resource identifies its
location. A true per-location *filter / "today per location"* view is a core-admin feature we
do **not** have and are **not** building for the mock. Locations are distinguishable by resource
name; grouping is not. Confirm that's acceptable for the call.

### Hours (last game starts 30 min before close; a round takes 30–60 min)

- **Brewtown:** Mon closed · Tue–Thu 11:00–20:00 · Fri–Sat 11:00–21:30 · Sun 11:00–18:30
- **Wellington City:** Mon closed · Tue–Thu 14:00–21:00 · Fri 14:00–22:30 · Sat 12:00–22:30 ·
  Sun 12:00–17:30

Modelled as per-package availability windows, with the window end = last-start time.
`TODO(verify)` the exact slot cadence and round duration (using 60 min + 15-min slots as a
placeholder; "30 min before close" vs a 60-min round is a fidelity detail).

---

## 3. Everyday booking packages (per-person, ticket tiers)

Prices are from their public site (not invented), but still `TODO(verify)` with Clay.

| Package | Location | Adult | Teen (13–17) | Child (5–12) | Notes |
|---|---|---|---|---|---|
| Classic round | Brewtown | $18 | $15 | $10 | family friendly |
| XXX round | Brewtown | $18 | $15 | — | **15+ age gate**; no child tier |
| Combo (26 holes) | Brewtown | $30 | $25 | $20 | consumes both courses; includes XXX |
| City round | Wellington | $18 | $15 | $10 | 13 holes |

**Brief contradictions to flag:** XXX is 15+, but "teen" is 13–17 (so 13–14-year-olds are under
15) and Combo lists a child price yet includes the 15+ XXX course. Demo handling: XXX offers
adult + teen only and the app shows a **"15+ — tell us if anyone in your group is under 15"**
warning; Combo keeps its listed child price but carries the same warning. `TODO(verify)` the
real age rule for XXX and Combo. Children need adult supervision (copy).

---

## 4. Deals (packages with narrow availability windows + location)

| Deal | Detail | Price | Where | How modelled |
|---|---|---|---|---|
| Family Pass | 2 adults + 2 kids (extras below) | $55 | both | bundle, per location |
| Mates and Dates | 4 players + 4 drinks (1pp) | $100 | both | flat |
| Creaky Bones | 1 round + 1 drink, 6–7pm | $25 | both | flat, window 18:00–19:00 |
| Little Critters | all ages, 3–4pm | $10 | both | flat, window 15:00–16:00 |
| Wicked Wednesdays | 1–5pm Wednesday, all ages | $13 | Brewtown | flat, Wed 13:00–17:00 |
| Eternal Putters | 2 players, both courses, 2 drinks | $70 | Brewtown | flat, consumes both |
| Happy Gilmore | 4 players, both courses (26 holes), 8 drinks | $180 | Brewtown | flat, consumes both |
| Love at First Bite | 2 players, 2 cocktails, 1 pizza | n/a | Brewtown | **`available: false`** |
| Hungry Gilmore | Happy Gilmore + 4 pizzas | n/a | Brewtown | **`available: false`** |
| Corporate Ghouls | course + drink, or whole venue | POA | — | **enquiry form only**, not bookable |

- Family Pass extras differ by location (Brewtown: kids 16 and under, lollies, 2nd round half
  price; Wellington: 2 adults + 2 kids under 16 OR 3 kids under 12). The lollies / half-price
  2nd round can't be expressed in pricing — they live in the deal's copy. `TODO(verify)`.
- "N drinks" included in several deals is copy, not a priced line (no real bar integration).
- Naming voice: Haunting Hutt deals (Brewtown), Scary City deals (Wellington), Corporate Ghouls.

---

## 5. Money (all fake for the demo)

- Fake payment adapter; **full payment** online, no deposit path for the mock unless you want
  group deposits shown. `hold_minutes` 15.
- Refund/cancellation policy: real policy unknown. Placeholder schedule (100% ≥48h / 0% after),
  `TODO(verify)`. Brand joke "no refunds if too scary" is copy, not policy.
- No real Stripe, no payout account. `TODO(verify)` none needed for a mock.

---

## 6. Rules to bake in (shown before paying)

Pre-payment info panel + site copy: no refunds if too scary; **strobe hole — epilepsy, tell
staff**; uneven floor / footwear advised; don't touch props; no dogs; fog not guaranteed.
(These are the brief's required warnings.)

---

## 7. Brand / look (unique to this venue — not a recolour of any existing venue)

- **Vibe:** campy family-friendly horror; glow-in-the-dark haunted house (black lights, fog,
  projections); pun-heavy copy.
- **Palette:** near-black background, neon green accent **`#1aff3c`**, hot pink / purple /
  pumpkin orange secondary glows, white text.
- **Type:** dripping horror display font for headlines — **Creepster** (OFL, self-hosted woff2;
  CSP forbids third-party fonts, so no Google Fonts CDN). Clean self-hosted sans for body/nav
  (Inter or similar).
- **Shape language:** **sharp corners** (Kenan's call — their real site uses pills; we keep the
  mood, drop the rounding). Avoid the generic rounded-everything AI look.
- **Interaction:** glow hovers, drifting fog/particles, a spooky loading screen, playful
  microcopy. Fun to be on, not a template. Reduced-motion honoured throughout.
- **Imagery:** dark hero; **placeholders / generated / CSS glow only** — do not hotlink or copy
  their photos.
- **Nav:** Home · Pricing & Deals · Locations · Vouchers · Why Choose Us · Contact ·
  Leaderboards · FAQ.
- **Homepage:** hero ("Join the Spooktacular Fun"–style), three cards (Family / Adults /
  Corporate: Enquire), deals grid, guest reviews (faked), contact form.
- **Leaderboards:** one per location, "one putt away from eternal glory" — faked data.

This is deliberately distinct from the repo's existing mini-golf venue (lime / rounded /
clean-sans) in concept, layout, motion and display font.

---

## 8. Demo-only fakes (venue layer, no core change)

- **Corporate request form** → a venue-level **enquiry inbox** screen with status new / quoted /
  confirmed. Fields: name, company, email, phone, location, preferred date(s), group size,
  course-only vs whole venue, drinks/food wanted, message. Stored demo-side (not the real
  bookings DB), nothing emailed.
- **Voucher / gift-card shop** → a shop page + fake checkout that issues a voucher code.
  Modelled on how passes are sold; demo-only, not a real stored-value product.

---

## 9. The 5-minute demo flow (what Clay clicks through)

Homepage → book a **Family Pass at Brewtown** (location → date → time → tickets/group →
course/deal → details → fake payment → confirmation) → submit a **corporate request** → buy a
**voucher** → open **admin** (today's bookings, enquiry inbox, one calendar). Seeded fake
bookings so admin isn't empty. Mobile + desktop.

**Implemented flow order (`app/booking-ui.js`):** location → **course/deal** → date → time →
players/tickets → (extras) → details → fake payment → confirmation. The engine prices and
checks availability per package, so the course/deal is chosen before the date rather than after
— the same steps as the brief, reordered to stay bookable on the real engine. Time-restricted
deals only ever show slots inside their window (the engine enforces it); the two
`available: false` deals render greyed-out and non-selectable.

---

## 10. TODO(verify) — before this is anything but a mock

- Contact email/phone, GST status + number, exact domains.
- Resource capacities (concurrent players per course).
- Exact slot cadence / round duration vs "last game 30 min before close".
- All prices (from public site, not confirmed with Clay), Family Pass extras, drinks inclusions.
- XXX and Combo real age rule (the 15+ / teen / child contradiction above).
- Real refund/cancellation policy and whether any deposit applies to groups.
- Corporate Ghouls pricing (POA).
- Whether the per-location admin view / filter is needed (not built in the mock).

---

## 11. Not in the mock

Real payment, real auth, real email/SMS, POS, per-location admin filtering, a real stored-value
voucher product, a real enquiry→email pipeline.
