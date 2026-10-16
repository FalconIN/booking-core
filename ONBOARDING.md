# ONBOARDING: adding a new venue

Each venue gets its own look. **Never start from another venue's theme or site, and never recolour one.** `npm run check` fails if two venues share a concept, layout, signature interaction, motion style, display font or near-identical colours.

## 1. Interview the owner

- **Packages:** names, what is included, prices (flat, per guest, per child plus adult), minimums, durations, buffers.
- **Slots:** days, time windows, fixed start times or an interval, lead time, how far ahead people can book, special days (e.g. different Friday/Saturday slots).
- **Capacity:** rooms/areas/equipment, how many people or units each holds, which packages block everything (exclusive hire).
- **Add-ons:** food and extras, variants, prices, charged at checkout or collected on arrival, whether a food choice is required.
- **Policies:** edit cut-off, refund schedule, hold length, how many open holds a customer may have.
- **Tax:** GST registered? (number, whether prices include GST).
- **Payments:** card only, Afterpay, deposits (not supported yet).
- **Messaging tone:** how they talk to customers, SMS and email wording for each event.
- **Brand:** logo, colours, photos, socials, who the customers are (parents of toddlers? teens? corporate?).
- **Existing bookings** to import, and from which system.

Never invent facts. If an answer is missing, write `TODO` in the config and list it in the `todo` array.

## 2. Scaffold

`node scripts/new-venue.mjs <slug> --name="Venue Name"` creates `venues/<slug>/` with a neutral `venue.json`, theme and site folders and a `DESIGN.md` brief. The theme identity fields are `TODO(design)` on purpose.

## 3. Fill the config

Edit `venues/<slug>/venue.json` (schema in `core/lib/config.js`, rules in BUILD.md section 7). `npm run check` validates it. Resolve every `TODO` before launch.

## 4. Design direction

Research the brand, then write **three clearly different directions** in `venues/<slug>/DESIGN.md` (one-line concept; type pairing; palette with hex values; layout approach; motion personality; signature interaction; imagery treatment). They must differ in layout and motion, not only colour. **Stop and let the owner pick** (or mix). Record the choice in `DESIGN.md`.

## 5. Build the theme and bespoke site

- `venues/<slug>/theme/`: `tokens.css` (all tokens in `scripts/lib/theme-checks.mjs` `REQUIRED_TOKENS`), `theme.json` (concept, layout, signature, motion, fonts), `strings.json` (flow copy overrides), `overrides.css` (restyle the flow structurally via `body[data-layout]` and `#flow[data-step]`), self-hosted fonts and real photos in `assets/`.
- `venues/<slug>/site/`: the venue's own pages, plain HTML/CSS/ES modules, no build step. Use the live helpers `/api/public/packages` and `/api/public/availability-summary`; every Book button deep-links to `/app/?package=<key>`.
- Interaction requirements (BUILD.md 11.3): hover/press states, lightbox, accordions, skeletons, price ticker, sticky mobile CTA, one signature interaction, reduced-motion versions of everything.
- Real photos only. Copy in the venue's own voice, never filler.

## 6. Check it by eye and by test

- Screenshots at 390 / 768 / 1440 px of every site page and every flow step; look at them yourself and fix anything generic, cramped or off-brand (`tests/e2e/wonderworld-site.test.js` shows the pattern).
- Interaction tests, the contrast check (`node scripts/theme-contrast.mjs`), and performance numbers (LCP < 2.5 s, CLS < 0.1, JS < 150 KB gzip) on a throttled run.

## 7. Seed and demo

`node scripts/seed.mjs` on a **dev** database fills the admin dashboard with clearly fake bookings. It refuses to run when `NODE_ENV=production`.

## 8. Bundle and deploy

`node scripts/bundle.mjs --venue=<slug>` builds the venue-only tarball (core plus this venue; never another venue's files). Then follow RUNBOOK.md: host user/database/roles/`.env`, `scripts/deploy.sh <tag>`.

## 9. Monitors and backups

Uptime monitor on `/health` (keyword `ok`), nightly `backup.sh` with off-site `BACKUP_REMOTE`, a calendar reminder for `restore-test.sh` every two months, Stripe webhook and Twilio status callback URLs set, Firebase project for sign-in.

## 10. Handover

Walk the owner through the admin (today, bookings, create/move/cancel/refund, blocks, reports, customers), give them the RUNBOOK sections that concern them, and list anything still `TODO`.
