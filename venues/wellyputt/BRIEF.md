# WellyPutt Mini Golf: onboarding brief

**Slug:** `wellyputt` · **Status:** **built 2026-10-25.** All three core features (8.1
ticket tiers, 8.2 seasons, 8.3 deposits) are implemented and tested; the venue config,
site and booking flow are live and a real booking has been taken end to end.
`npm run check` is green. One item is held back pending a separate decision: guest
checkout (§8.4). Every unresolved venue fact is still `TODO(verify)` in section 9.

Source of every fact below: Kenan's brief, plus research of `https://www.wellyputt.co.nz`
(home, `/groups`, `/faq`, `/about`) on 2026-10-25, plus the approved design mock.
Nothing here is invented. Anything unknown is `TODO(verify)` and listed in section 9.

---

## 1. Venue basics

| Field | Value |
| --- | --- |
| Name | WellyPutt Mini Golf |
| Address | **Level 1**, 5 Wigan St, Te Aro, Wellington |
| Timezone | `Pacific/Auckland` |
| Currency / locale | NZD / en-NZ |
| Email | hello@wellyputt.co.nz |
| Phone | 0210 8100 567 |
| Venue type | Indoor mini golf, 16 holes across 3 themed rooms (Cityscape, Ocean, Tinyland) |
| GST | Prices are GST-inclusive |
| Domain | wellyputt.co.nz — replacing the existing site · `TODO(verify)` cutover date |

Access note found in research: **no wheelchair access** (level 1 of an old building, no
lift). Worth stating on the site; not a config field.

## 2. What is bookable

Four booking types, matching the approved mock's step 1:

1. **A round** — self-serve, paid online in full. 90 min (see §4).
2. **Birthday** — a round plus a reserved table. Group path.
3. **Company outing** — "5 or 50 of you". Group path.
4. **Private session** — whole venue. Group path.

Groups 2–4 take a **deposit**, not full payment (§6).

## 3. Capacity and resources

Modelled as **one resource** (the course), capacity = concurrent players per slot.
Slots start every **15 minutes**; each booking holds capacity for its full duration, so
the staggered-start flow of a real course is represented without modelling each room.

- Max players per online booking: **15** (confirmed, and already in the mock).
- Per-slot course capacity: **40 concurrent players** — a placeholder for the demo,
  `TODO(verify)` before launch.
- Buffer / cleanup between bookings: **0** (a flowing course, not a room turnover).
- Private session takes the whole venue (exclusive), so it blocks every other booking.

## 4. Round length

Published as "60–90 minutes". Core needs one fixed `duration_min` per package because it
drives slot overlap and the capacity check.

**Decision: 90 minutes.** Books the worst case so the course can never oversell, which the
FAQ says is the common outcome ("depends on team size, how busy it is, and skill level").

## 5. Prices

All GST-inclusive, all confirmed from the live site and Kenan's brief:

| Ticket | Price |
| --- | --- |
| Adult | $24.00 |
| Concession (students, Gold Card, Community Card) | $20.00 |
| Kid (under 16) | $18.00 |
| Family Pass | $66.00 — **either** 2 adults + 2 kids **or** 1 adult + 3 kids |

Concessions **must show a valid card on site**; an online concession booking without a card
pays the difference on arrival. That is a staff/arrival rule, not an online price rule.

Group prices: **`TODO(verify)`** — nothing published, and the mock says "package prices are
confirmed with you after enquiry".

> This pricing does **not** fit any of core's three pricing models. See §8.1.

## 6. Money

- **Rounds:** full payment online. (FAQ: "Online booking ... requires full payment in advance".)
- **Groups:** a **deposit** secures the booking. Deposit amounts: `TODO(verify)`.
- **Group deposits are non-refundable.**
- Groups of **6+** must confirm numbers ahead of time.
- Groups of **6+ during November/December** must pay **in full** before arriving.
- Refunds carry a **minimum $5 processing fee**.
- No refunds for on-site payments, food or drinks.
- Who gets paid: the venue's own Stripe account · `TODO(verify)` account details.
- Afterpay: not requested. Leaving it off.

**Cancellation / refund policy (verbatim intent from the FAQ):**

- Standard: at least **48 hours** before the start time.
- Large, corporate or private sessions in **Nov/Dec**: at least **7 days**.
- No-shows and late cancellations may be charged the full balance.
- No refunds after the cancellation window, after game time has passed, or for no-shows.
- **Late arrival:** more than **15 minutes** late may be cancelled at capacity, no refund.

**Refund schedule to encode:** `TODO(verify)` — the published policy is a binary
(full refund before the window, none after) rather than a percentage ladder. Confirm
whether it is 100% before 48h / 0% after, minus the $5 fee.

**Self-service changes:** customers may **move or edit up to 48 hours** before, mirroring
the cancellation window so one rule covers both. Core enforces the cutoff and re-prices.

**Vouchers:** one discount voucher per transaction; a **Family Pass already counts as one**,
so no voucher on top. Vouchers must be applied before payment — no retro-refunds to add one.
Gift cards exist on the current site · `TODO(verify)` whether gift cards/vouchers are in
scope for this build or stay on the current provider.

## 7. Hours

**Off-peak (term time):** Mon 10–6 · Tue–Wed **closed** · Thu–Sun 10–8
**Peak (school holidays + Christmas):** Mon–Tue 10–6 · Wed–Sun 10–8

Last entry equals closing time. Hours are "subject to change"; special events may affect them.

Tue/Wed closures are **rounds only** — private sessions and large groups can be booked on
closed days by arrangement, at least 24 hours ahead, with a deposit. That is expressible:
the round package and the private package each get their own availability days.

Peak vs off-peak is **not** expressible today. See §8.2.
Peak date ranges for the coming year: `TODO(verify)` (NZ school holiday dates + the
Christmas period Kenan actually treats as peak).

## 8. Three things core cannot express (all approved to build as generic features)

Each is a **generic, config-driven** core feature with tests proving every existing
venue behaves **identically** when the feature is unused. No venue names in core
(hard rule 1), no venue-specific branches.

### 8.1 Ticket-tier pricing — **BUILT** (DECISIONS D11.3)

Core has `flat`, `per_guest`, `per_child_plus_adult`. WellyPutt needs three independent
tiers plus a bundle that is cheaper than its parts and has two valid compositions.

**Proposal:** a new `ticket_tiers` member of the existing `PricingSchema` discriminated
union — named tiers each with a price, plus optional bundles with guest-composition rules.
Priced by the existing pure `price()` function so quote lines, the pricing snapshot,
refunds and admin reports all keep working unchanged.

### 8.2 Date-range availability overrides — **BUILT** (DECISIONS D11.3)

`AvailabilityOverrideSchema` is keyed by **weekday only**; there is no date concept.

**Proposal:** add an optional `from`/`to` date range (and a season label) to the override
schema, falling back to the weekday rules when no range matches. This also gives every
venue blackout dates and public-holiday hours, which none of them can express today.

### 8.3 Deposits — **BUILT** (DECISIONS D11.3)

`payments.options` already accepts `'deposit'` in the zod enum, but `grep` finds **zero**
implementation in `core/`. A venue can set it today and silently get full-payment
behaviour. That is a latent bug independent of WellyPutt.

**Proposal:** no new payment path. Core already splits money into `charge_now_cents` /
`collect_on_arrival_cents` and already has `createAdjustmentIntent` + `applyManualPayment`
for later top-ups. A deposit is the same shape: config `deposit: { percent | fixed_cents,
min_cents }` that changes only what `price()` puts in `charge_now_cents`, leaving the
balance as an amount owing on the booking. One booking, one pricing snapshot, one refund
path. Needs a "balance owing" concept plus the non-refundable-deposit rule from §6.

### 8.4 Guest checkout — **NOT APPROVED, NOT BUILT. Awaiting Kenan.**

**Core cannot do guest checkout today.** `authMiddleware` returns 401 for any
`auth: 'customer'` route without a bearer token, `req.actor` is populated from verified
claims only (hard rule 6), and ownership everywhere is `customers.auth_uid = actor.uid`.

The good news: the **data model already supports it.** `customers.auth_uid` is nullable
and `createWalkInCustomer()` already creates customers with `auth_uid = NULL` for
admin/phone/import bookings. Only the auth and route layer blocks it.

**Smallest generic change** (four parts, all config-driven, no venue specifics):

1. **A `'guest'` auth tier** in the router factory: accepts a verified customer token if
   one is present, otherwise sets `req.actor = { uid: null, role: 'guest' }`. The role is
   assigned *by the router*, never read from the body, so hard rule 6 still holds. Enabled
   per venue by config so every existing venue keeps requiring sign-in.
2. **`requestHold` accepts a guest actor**: resolves the customer by normalised
   email + phone instead of `auth_uid`, reusing the existing no-`auth_uid` customer path.
3. **A booking-access token**: HMAC-signed, scoped to exactly one `booking_id`, short
   expiry, single purpose — emailed as the magic link. A new `'booking-token'` tier
   authorises only that booking's routes. It must never allow listing other bookings.
4. **Ownership checks** extended to accept either a matching `auth_uid` *or* a valid
   booking-access token for that id, and `ownership-idor-all-customer-routes` extended to
   prove a token for booking A cannot touch booking B.

**What this costs / risks, honestly:**
- Anonymous hold creation is an abuse vector. The honeypot, bot-check hook and per-IP
  hold rate limit already exist, but the per-customer limit becomes meaningless, so the
  per-IP and per-phone limits carry the load (the phone bucket is currently never even
  passed by the route — a gap worth closing alongside).
- It touches the most security-sensitive file in the repo. It needs its own tests for
  every existing venue proving sign-in is still mandatory where configured.
- This is **not** a small change. It is bigger than any of 8.1–8.3.

**Recommendation:** ship the demo on the existing signed-in flow, and treat guest
checkout as its own task with its own review, rather than folding it into this one.

## 9. Every `TODO(verify)`

1. **Per-slot course capacity** — using a **40-player placeholder**; buffer is **0**
2. **Private session minimum: 25+ or 40+** — the live site contradicts itself (FAQ says
   "ideally teams of 25+", `/groups` says "larger teams of 40+ players")
4. **Minimum age: 6+ vs 8+.** The FAQ's "years 6 and up" means **age 6**, not school
   Year 6 (Kenan's clarification); the about page says "ages 8 and up". Still unresolved.
5. Group prices per type (birthday / company / private)
6. Group deposit amounts, and whether percent or fixed
7. Add-on prices: reserved table, temperance-bar drinks package (mock shows "Price TBC")
8. Refund schedule as percentages, and how the $5 fee interacts
9. Peak season date ranges for the coming year
10. Stripe account details
11. GST number (prices are GST-inclusive; number not published)
12. Domain cutover date
13. Whether the 2nd phone number (0210 858 2388, FAQ, private sessions) should be published
14. Confirmation / reminder email copy, in WellyPutt's voice, for Kenan's approval
15. Staff-notification recipient (dev default only)

**Demo data rule:** every unresolved money value above is filled with a **clearly fake**
demo number so the flow runs end to end. Fake values are obvious on sight (e.g. $1.00,
$99.00) and never a plausible real price, so none can be mistaken for a confirmed fact.

**Out of scope:** gift cards and vouchers stay on the current provider. The mock's
`gift-cards.html` is kept as a **static page only** — no core voucher feature.

## 10. Customers and messaging

- **Sign-in: guest checkout for rounds** (name, email, phone), with a **magic-link email**
  for "my bookings" / cancel. Core cannot do this today — see §8.4. **Not being built
  until Kenan approves that change.** Until then the demo runs on the existing signed-in
  flow (dev auth adapter).
- **Confirmations:** **email only**. No SMS, so no Twilio dependency or per-message cost.
- **Reminder:** 24 hours before, by email.
- **Extra fields to collect:**
  - Birthday bookings: **birthday child's name + age**.
  - All bookings: a free-text **"anything we should know?"**.
  - The **no-wheelchair-access** note must be shown **before payment**, not buried in the
    FAQ — the venue is up a staircase with no lift.
- Staff notification on new bookings: `TODO(verify)` recipient. Defaults to
  hello@wellyputt.co.nz **in dev only**, never wired to a real inbox without Kenan's say.
- Copy must be in WellyPutt's own voice: playful, punny, banter-forward ("the HOLE
  package", "epic"). Drafted for approval, never invented facts.

## 11. Design

**The design is already decided — the "three directions" step is skipped** at Kenan's
instruction. The build matches the approved mock.

| Token | Value |
| --- | --- |
| Page / header / footer bg | `#1f3a33` |
| Cards, panels, bands | `#27473f` |
| **Primary CTA (the only "book" colour)** | `#8dc63f` |
| CTA hover | `#a0d94f` |
| Secondary accents, tags, icons | `#1e9e4b` |
| Dark ink (text on lime) | `#0e1a17` |
| Muted text on dark | `#b9c7c1` |
| Headings | Outfit 800, `line-height 1.04`, `letter-spacing -0.02em` |
| Body | Inter, 16px, `line-height 1.55` |
| Radius — buttons and tags | **`999px` (pill)** |
| Radius — cards and photos | **`16px`** |
| Max width / gutter | `1200px` / `clamp(16px, 5vw, 48px)` |
| Ease | `cubic-bezier(0.22, 0.61, 0.36, 1)` |

- **Signature interaction:** golf-ball button hover.
- **Corners resolved** (Kenan, 2026-10-25): **pill** buttons and tags (`999px`), **16px**
  cards and photos. The mock's own `--radius: 10px` token and its "square edges" comment
  are superseded — do not use 10px.
- **Photos:** 23 images from the mock's `assets/img` — 9 hole photos, 3 room photos,
  5 people/party photos, seating, 2 founders, logo. Real photos only, no placeholders.
- **Booking flow:** staged, one step at a time, with a **sticky summary sidebar**, matching
  the mock's `book.html` (type → who → date/time → extras for groups → details) and the
  staged, one-step-at-a-time feel of the platform's other customer flows.
- Reduced-motion variants required for every animation.

## 12. Build order (approved by Kenan, 2026-10-25)

1. **(a)** Core feature **8.1** — ticket-tier pricing + tests for all venues.
2. **(b)** Scaffold `venues/wellyputt/`, fill `venue.json`, build the frontend to the mock.
3. **(c)** Core feature **8.3** — deposits + tests for all venues.
4. **(d)** Core feature **8.2** — date-range seasons + tests for all venues, **last**.
5. `npm run check` green, seed demo bookings, screenshot customer + admin at 390 / 1440.

**Peak hours are now configured** as a date-ranged season on the round package: peak
Mon-Tue 10-18 and Wed-Sun 10-20, which correctly opens the normally-closed Tue/Wed.
Verified live: a term-time Tuesday is closed, a peak Tuesday offers 10:00-16:30, and a
peak Wednesday runs to 18:30 (a 90-minute round must finish by the 20:00 close). The
DATE RANGE itself is a placeholder — see TODO(verify) 9.

**Guest checkout (§8.4) is not in this order.** It needs Kenan's approval on the auth
change first; until then the demo uses the existing signed-in flow.

**Audit status (resolved):** `body-parser` and the nodemailer advisories were fixed with a
non-breaking `npm audit fix`. The **zod `<4.6.6`** high is knowingly accepted and recorded
as **DECISIONS D11.2** — the zod 3→4 migration is explicitly out of scope for this task.
`scripts/check.mjs` now parses `npm audit --json` and fails on any high/critical **not**
on an explicit accepted list, so a new high still breaks the build. Nothing is deployed
(no release tags, `deploy.sh` never run against a host, `dist/*.tgz` are stale local
artifacts), so live exposure is nil — but this must be revisited before first deploy.
