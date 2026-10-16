# Wonder World Westgate: design directions

**Status: waiting for Kenan's pick (or a mix). Nothing in `venues/wonderworld/site/` is built yet.**

## Brand research: what I could and couldn't find

A web search turned up nothing usable about the Westgate venue (only unrelated places with similar names), and `reference/www` does not exist (DECISIONS D0.1). So these directions rest only on what the brief says: a kids' play and party venue, booked mostly by **parents arranging a child's party**, using the **`clay` theme** (very large radii, soft layered shadows with an inner highlight, pastel palette, chunky buttons that squash on press). No logo, mascot, photos or real copy exist yet.

**Needed from Kenan before the build:** logo and brand colours if any, 8 to 12 real venue photos, the real package names and descriptions, and a couple of lines of how the venue talks to parents. Until then the site uses clearly marked placeholder copy and photo slots, never stock images or invented claims.

All three directions are clay, so they share the tactile feel but differ in layout, type, palette and motion. Fonts below are free Google Fonts and will be **self-hosted** (the CSP allows no third-party stylesheets). Every palette is checked by `scripts/theme-contrast.mjs` (4.5:1) and the sameness check before it goes in.

---

## Direction A: "Sunday-morning picture book"

*Every page is a spread in a chunky children's picture book, turning as you scroll.*

- **Type:** display **Fredoka** (rounded, friendly), body **Nunito**.
- **Palette:** cream `#FFF4E3` paper, ink `#2D2A3E`, tomato `#D6452B` (primary), sky `#2F7FB8`, butter `#F6C453`, leaf `#3E8E5B`.
- **Layout:** one narrow centred storybook column on mobile; on desktop, an asymmetric two-page spread (text left, a big rounded "illustration plate" right) that alternates sides per section. Package cards are "story cards" with a folded-corner tab.
- **Motion:** gentle and slow. Pages "settle" into place with a slight rotation and soft overshoot; buttons squash like a pressed pillow.
- **Signature interaction:** a **page-curl on the packages section**. Dragging or swiping a card flips to the next package like turning a page (keyboard: arrow keys; reduced motion: a plain cross-fade).
- **Imagery:** real photos inside rounded "frames" with a slight tilt and a clay border; hand-drawn spot illustrations for step art and the confetti-as-paper-scraps celebration.
- **Voice:** warm, reassuring, parent-to-parent ("We'll handle the cake-cutting chaos").

## Direction B: "Arcade cabinet at night"

*Dark, glowing, high-energy: a row of arcade machines, with clay buttons you want to smash.*

- **Type:** display **Bungee** (signage letters), body **Lexend**.
- **Palette:** night `#17142B` base, panel `#241F45`, neon pink `#FF5C9A`, electric teal `#2FE0C9` (primary buttons use dark text on teal), sunshine `#FFD84A`, text `#F5F2FF`. Clay shadows become coloured glows.
- **Layout:** full-bleed horizontal "game select" screen. The packages are a row of cabinets you scroll sideways on mobile, a **3D-tilted wall of cabinets** on desktop. Sections are separated by marquee-style light strips.
- **Motion:** snappy and punchy: fast durations, hard overshoot, screen-shake on the confirmation, light-up hover states.
- **Signature interaction:** a **"Press Start" package picker**. A big clay joystick-and-button panel; pushing the joystick cycles packages, pressing the red button selects one, with arcade sound off by default and a mute-first toggle if added.
- **Imagery:** photos in CRT-style rounded screens with a faint scanline overlay (disabled for reduced motion); pixel-art accents for step art.
- **Voice:** playful, competitive ("Level up their birthday").
- **Risk:** dark theme needs the most contrast care, and it suits an older-kid audience more than toddlers. Say so if the venue skews young.

## Direction C: "Soft-play playground"

*The page is the venue itself: a bright floor plan of rounded play-zone blobs you wander through.*

- **Type:** display **Baloo 2** (bouncy), body **Quicksand**.
- **Palette:** pastel cloud `#F2F9FF` base, coral `#CF4A2E` primary, mint `#2A9D8F`, lavender `#7A5CC7` (small accents only, no gradients), lemon `#F4D35E`, ink `#233042`.
- **Layout:** an **illustrated map** hero where each package is a tappable play-zone blob (ball pit, slide tower, party room) that expands into its card. Sections are organic blob-shaped panels with no straight dividers.
- **Motion:** bouncy and springy. Blobs wobble on hover, content bounces in once on scroll, and the sticky Book button gently bobs while idle (not under reduced motion).
- **Signature interaction:** a **ball-pit cursor and tap trail**. Tapping or moving over the hero drops soft clay balls that settle at the bottom with simple physics (capped at ~40 elements, `transform` only; off under reduced motion).
- **Imagery:** real photos cut into blob masks; map illustration drawn per zone.
- **Voice:** excited but practical, short sentences for tired parents ("Pick a day. Pick a package. Done.").

---

## Comparison

| | A Picture book | B Arcade night | C Soft-play map |
|---|---|---|---|
| Mood | calm, nostalgic | loud, competitive | bright, playful |
| Layout | storybook spreads | cabinet wall, side-scroll | illustrated map and blobs |
| Motion | slow settle | snappy punch | springy bounce |
| Signature | page curl | Press Start picker | ball-pit trail |
| Best for | parents of under 8s | 8 to 14 year olds | all ages, most flexible |
| Contrast risk | low | highest | low |

**My recommendation: C**, because it suits the widest audience, is the most natural fit for clay, and makes the package choice (the booking's first step) the hero. A is the safe second choice.

## Decision

**Direction C "Soft-play playground" picked by Kenan on 2026-10-17.** Built as specified. Notes: package zones on the map come live from the venue config (no invented zone names); gallery tiles are labelled placeholders until real photos arrive; the FAQ only states facts from `venue.json`; the ball-pit trail is capped at 40 balls and off under reduced motion.
