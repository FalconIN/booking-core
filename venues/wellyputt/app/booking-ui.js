// WellyPutt booking flow — the venue's own frontend.
//
// All logic, validation, server quotes, holds and the one countdown come from
// the core headless controller (/core-web/flow.js); this file only renders.
// It owns the step ORDER too: WellyPutt asks "who's coming" before "when",
// because the course consumes capacity per player, so asking the headcount
// first means the slots we show are the slots that will still be there at
// checkout.
//
// Every price shown is the server's. Nothing here computes money.

import { createClient } from '/core-web/client.js';
import { createBookingFlow, validateStep, isTicketed } from '/core-web/flow.js';

const $ = (sel) => document.querySelector(sel);
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid) n.append(kid);
  return n;
};
const announce = (t) => { $('#live').textContent = t; };

// ---- dates ---------------------------------------------------------------
// One way of writing a date: "Mon 9 Nov, 12:30". A booking's local_date and
// local_start are already the venue's own wall clock, so this only formats
// them — and deliberately does NOT hand the string to `new Date()`, which
// would read it as UTC and shift the day for anyone east or west of the venue.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function dayLabel(localDate) {
  if (!localDate) return '';
  const [y, m, d] = String(localDate).split('-').map(Number);
  if (!y || !m || !d) return String(localDate);
  return `${WEEKDAYS[new Date(y, m - 1, d).getDay()]} ${d} ${MONTHS[m - 1]}`;
}
const hhmm = (t) => String(t ?? '').slice(0, 5);
const whenLabel = (date, start) => (date ? (start ? `${dayLabel(date)}, ${hhmm(start)}` : dayLabel(date)) : '');

// ---- the golf marks -----------------------------------------------------
// Three small SVGs, built as nodes like everything else (the venue's static
// rule forbids turning data into markup). They are the whole of the theme:
// a ball, a flag and the line they sit on.
const NS = 'http://www.w3.org/2000/svg';
const svg = (attrs, ...kids) => {
  const n = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  n.setAttribute('aria-hidden', 'true');
  for (const kid of kids.flat()) if (kid) n.append(kid);
  return n;
};
const shape = (tag, attrs) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

// A white ball with three dimples — the same mark the site rolls into its
// buttons, so the flow and the site are plainly the same product.
const ballSvg = (size = 15) =>
  svg({ viewBox: '0 0 16 16', width: size, height: size },
    shape('circle', { cx: 8, cy: 8, r: 7.4, fill: '#fff' }),
    shape('circle', { cx: 5.6, cy: 6, r: 0.95, fill: 'rgba(14,26,23,0.26)' }),
    shape('circle', { cx: 9.8, cy: 6.6, r: 0.95, fill: 'rgba(14,26,23,0.26)' }),
    shape('circle', { cx: 7.4, cy: 10, r: 0.95, fill: 'rgba(14,26,23,0.26)' }));

// A pin: pole plus pennant. Filled when the hole is played, outlined when it
// is still ahead.
const flagSvg = (w = 14, h = 20) =>
  svg({ viewBox: '0 0 14 20', width: w, height: h },
    shape('path', { class: 'pole', d: 'M3 19V1', fill: 'none', 'stroke-linecap': 'round' }),
    shape('path', { class: 'cloth', d: 'M3 1.6h8.2L8 5l3.2 3.4H3z', 'stroke-linejoin': 'round' }));

// "Checking times…" as a ball running down a line.
const rollingLine = (label) =>
  el('p', { class: 'rolling' },
    el('span', { class: 'rolling__track' }, el('span', { class: 'rolling__ball' }, ballSvg(11))),
    el('span', { text: label }));

// ---- step model ---------------------------------------------------------
// Our own order; each maps onto the core controller's own step names only for
// validation purposes.
// One pun per step at most, and none of them in the way of the instruction.
const STEPS = [
  { id: 'what', n: 1, title: 'Tee up your round', short: 'Your round' },
  { id: 'who', n: 2, title: "Who's playing?", short: 'Players' },
  { id: 'when', n: 3, title: 'Pick your tee time', short: 'Tee time' },
  { id: 'extras', n: 4, title: 'Anything else?', short: 'Extras' },
  { id: 'details', n: 5, title: 'Your details', short: 'Details' },
];

const ui = {
  open: 'what',
  done: new Set(),
  agreed: false,
  childName: '',
  childAge: '',
  freeText: '',
  paying: false,
};

let flow;
let client;
// Wire format is snake_case (docs/API.md), so these are auth_adapter / payments_adapter.
let clientConfig = { auth_adapter: 'dev', payments_adapter: 'fake' };

// Below this many spare places, a tee time is "filling up". Eight is a little
// over one large family — enough that the next group probably will not fit.
const TIGHT_SLOT = 8;

const pkgOf = (s) => s.packages.find((p) => p.key === s.selection.package_key) ?? null;
const isGroup = (s) => {
  const p = pkgOf(s);
  return p ? !isTicketed(p) : false;
};
// Which holes this round has. The extras step only exists when the package
// being booked actually has add-ons — but before anything is chosen, show the
// full round rather than quietly starting at four and growing to five.
const stepsFor = (s) => {
  if (!pkgOf(s)) return STEPS;
  return STEPS.filter((st) => (st.id === 'extras' ? (pkgOf(s).addons?.length ?? 0) > 0 : true));
};

// ---- ticket wording ------------------------------------------------------
// A tier as a plain noun: "Kid (under 16)" is the price-list name, but inside
// a sentence about who is playing it should read "2 kids".
function tierNoun(name, count) {
  const base = String(name ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
  return count === 1 ? base : `${base}s`;
}
// "2 adults + 2 kids" — what the bundle is made of, in words.
function compositionWords(pkg, composition) {
  return Object.entries(composition)
    .map(([tierKey, n]) => `${n} ${tierNoun(pkg.pricing.tiers.find((t) => t.key === tierKey)?.name ?? tierKey, n)}`)
    .join(' + ');
}
// What those same tickets would cost bought one at a time. A bundle is only
// worth suggesting when it beats this.
function compositionCost(pkg, composition) {
  return Object.entries(composition).reduce((sum, [tierKey, n]) => {
    const tier = pkg.pricing.tiers.find((t) => t.key === tierKey);
    return sum + (tier ? tier.price_cents * n : 0);
  }, 0);
}

// The best swap available right now: a bundle whose composition the chosen
// single tickets already cover, which costs less than those tickets do
// separately. Returns the biggest saving, or null when there is nothing to
// gain — a venue whose bundles are not actually cheaper never sees this.
function bestBundleSwap(pkg, selection) {
  const singles = new Map();
  for (const t of selection.tickets) singles.set(t.tier_key, (singles.get(t.tier_key) ?? 0) + t.quantity);

  let best = null;
  for (const bundle of pkg.pricing.bundles ?? []) {
    bundle.compositions.forEach((composition, compositionIndex) => {
      const covered = Object.entries(composition).every(([tierKey, n]) => (singles.get(tierKey) ?? 0) >= n);
      if (!covered) return;
      const saveCents = compositionCost(pkg, composition) - bundle.price_cents;
      if (saveCents <= 0) return;
      if (!best || saveCents > best.saveCents) best = { bundle, composition, compositionIndex, saveCents };
    });
  }
  return best;
}

// Take the bundle's tickets out of the singles and put one bundle in. The
// headcount is unchanged by construction, so nothing else has to move.
function applyBundleSwap(selection, swap) {
  const tickets = selection.tickets
    .map((t) => {
      const take = swap.composition[t.tier_key] ?? 0;
      return take ? { ...t, quantity: t.quantity - take } : t;
    })
    .filter((t) => t.quantity > 0);

  const bundles = [...selection.bundles];
  const at = bundles.findIndex((b) => b.bundle_key === swap.bundle.key && (b.composition_index ?? 0) === swap.compositionIndex);
  if (at >= 0) bundles[at] = { ...bundles[at], quantity: bundles[at].quantity + 1 };
  else bundles.push({ bundle_key: swap.bundle.key, composition_index: swap.compositionIndex, quantity: 1 });

  flow.setTickets({ tickets, bundles });
  announce(`Switched to ${swap.bundle.name}, saving ${money(swap.saveCents)}`);
}

// A short human blurb per package, from facts the venue publishes.
const BLURB = {
  round: 'Walk the course, 60–90 min',
  birthday: 'Any age, reserve a table',
  company_outing: 'From 5 to 50 players',
  private_session: 'The whole venue to yourselves',
};

// ---- the putt: where you are in the round -------------------------------
// A flag per step on one line, with the ball sitting at the hole being played.
// Completed holes are lime and go back when clicked; the one in play is white
// and breathes; the ones ahead are outlined. It replaces a percentage bar
// because a round of golf is counted in holes, not percent.
function puttTrack(s, { sunk = false } = {}) {
  const defs = stepsFor(s);
  const order = defs.map((d) => d.id);
  const atIndex = sunk ? defs.length - 1 : Math.max(0, order.indexOf(ui.open));
  const lastIndex = defs.length - 1;
  // The flags are 14px wide and spread with space-between, so the first sits
  // at 7px and the last at 7px from the right. The ball has to land on a flag,
  // not at a percentage of the container, so it uses the same arithmetic.
  const FLAG_W = 14;
  const fracOf = (i) => (lastIndex === 0 ? 0 : i / lastIndex);
  const atOf = (i) => `calc(${(FLAG_W / 2).toFixed(0)}px + ${fracOf(i)} * (100% - ${FLAG_W}px))`;

  const flags = defs.map((d, i) => {
    const done = sunk || (ui.done.has(d.id) && i < atIndex);
    const now = !sunk && i === atIndex;
    const cls = `putt__flag ${done ? 'putt__flag--done' : now ? 'putt__flag--now' : ''}`;
    // Only a hole already played is a button; the rest are markers, so nothing
    // reachable by keyboard does nothing when you get there.
    if (done && !sunk) {
      return el('button', {
        class: cls, type: 'button',
        'aria-label': `Back to hole ${i + 1}: ${d.short}`,
        onclick: () => openStep(d.id),
      }, flagSvg());
    }
    return el('span', { class: cls, 'aria-hidden': 'true' }, flagSvg());
  });

  const ball = el('span', { class: 'putt__ball', style: `left:${atOf(atIndex)}` }, ballSvg());
  const cup = sunk ? el('span', { class: 'putt__cup', style: `left:${atOf(lastIndex)}` }) : null;

  return el('div', { class: `putt${sunk ? ' putt--sunk' : ''}` },
    // The total only appears once it is settled. Until a package is chosen we
    // do not know whether this round has an extras hole, and a count that
    // changes from 5 to 4 underneath someone mid-flow is worse than no count.
    el('p', { class: 'putt__label' },
      el('b', { text: `Hole ${atIndex + 1}` }), pkgOf(s) ? ` of ${defs.length}` : ''),
    el('div', { class: 'putt__track' },
      el('span', { class: 'putt__line' }),
      el('span', { class: 'putt__line-done', style: `width:${fracOf(atIndex) === 0 ? '0px' : `calc(${fracOf(atIndex)} * (100% - ${FLAG_W}px))`}` }),
      cup,
      el('div', { class: 'putt__flags' }, flags),
      ball),
    el('p', { class: 'putt__now-name', text: defs[atIndex]?.title ?? '' }));
}

// ---- rendering ----------------------------------------------------------
function stepShell(s, def, body, summaryText) {
  const isOpen = ui.open === def.id;
  const isDone = ui.done.has(def.id) && !isOpen;
  const card = el('div', { class: `gift-step ${isOpen ? 'is-open' : isDone ? 'is-done' : 'hidden-step'}`, 'data-step': def.n });
  card.append(
    el('div', { class: 'gift-step__head' }, el('span', { class: 'gift-step__n', text: String(def.n) }), el('h3', { text: def.title })),
    el(
      'div',
      { class: 'gift-step__summary' },
      el('span', { text: summaryText ?? '' }),
      el('button', { class: 'change', type: 'button', onclick: () => openStep(def.id) }, 'Change')
    ),
    el('div', { class: 'gift-step__body' }, body)
  );
  return card;
}

function continueBtn(label, enabled, onClick) {
  return el('button', { class: 'btn btn--primary mt-m', type: 'button', disabled: !enabled, onclick: onClick }, label);
}

// Opening a step moves it somewhere else on the page: the one you just
// finished collapses to a single line above it. Without putting the new step
// back under the header you are left looking at wherever the old Continue
// button used to be — on a phone that is often the footer. Only ever called
// on a deliberate step change, never on a re-render, so it cannot fight
// someone scrolling or typing.
function revealOpenStep() {
  requestAnimationFrame(() => {
    const open = $('.gift-step.is-open') ?? $('#confirm:not(.hidden)');
    if (!open) return;
    const headerH = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header-h'), 10) || 72;
    const top = open.getBoundingClientRect().top + window.scrollY - headerH - 14;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: Math.max(0, top), behavior: still ? 'auto' : 'smooth' });
  });
}

function openStep(id) {
  ui.open = id;
  render();
  revealOpenStep();
}

function advance(s, from) {
  ui.done.add(from);
  const order = stepsFor(s).map((x) => x.id);
  const next = order[order.indexOf(from) + 1];
  ui.open = next ?? from;
  render();
  revealOpenStep();
}

// -- step 1: what ---------------------------------------------------------
function stepWhat(s, def) {
  const grid = el('div', { class: 'gift-options', style: 'grid-template-columns:repeat(2,1fr)' });
  for (const p of s.packages) {
    grid.append(
      el(
        'button',
        {
          class: `gift-option ${s.selection.package_key === p.key ? 'is-sel' : ''}`,
          type: 'button',
          onclick: async () => {
            await flow.selectPackage(p.key, { advance: false });
            ui.done.clear();
            render();
          },
        },
        el('span', { class: 'name', text: p.name }),
        el('span', { class: 'muted', style: 'font-size:0.82rem', text: BLURB[p.key] ?? '' })
      )
    );
  }
  const body = [grid, continueBtn('Continue', Boolean(s.selection.package_key), () => advance(s, 'what'))];
  return stepShell(s, def, body, pkgOf(s)?.name);
}

// -- step 2: who ----------------------------------------------------------
function ticketRow(s, { key, label, price, qty, onChange, max }) {
  return el(
    'div',
    { class: 'ticket-row' },
    el('div', {}, el('div', { class: 't-name', text: label }), el('div', { class: 't-price', text: money(price) })),
    el(
      'div',
      { class: 'stepper' },
      // The glyph is wrapped so it can sit ABOVE the golf-ball face that rolls
      // in behind it on hover; a bare text node cannot be stacked.
      el('button', { type: 'button', 'aria-label': `One fewer ${label}`, disabled: qty <= 0, onclick: () => onChange(qty - 1) }, el('span', { text: '−' })),
      el('span', { class: 'qty', text: String(qty), 'aria-live': 'polite' }),
      el('button', { type: 'button', 'aria-label': `One more ${label}`, disabled: qty >= max, onclick: () => onChange(qty + 1) }, el('span', { text: '+' }))
    )
  );
}

function stepWho(s, def) {
  const pkg = pkgOf(s);
  const body = [];
  if (!pkg) return stepShell(s, def, [el('p', { class: 'muted', text: 'Pick what you are booking first.' })], '');

  if (isTicketed(pkg)) {
    const sel = s.selection;
    const qtyOf = (k) => sel.tickets.find((t) => t.tier_key === k)?.quantity ?? 0;
    const bundleQty = (k, ci) => sel.bundles.find((b) => b.bundle_key === k && (b.composition_index ?? 0) === ci)?.quantity ?? 0;
    const derived = flow.derivedGuests();
    const room = Math.max(0, pkg.guests.max - derived.total);

    const setTicket = (k, q) => {
      const rest = sel.tickets.filter((t) => t.tier_key !== k);
      flow.setTickets({ tickets: q > 0 ? [...rest, { tier_key: k, quantity: q }] : rest });
    };
    const setBundle = (k, ci, q) => {
      const rest = sel.bundles.filter((b) => !(b.bundle_key === k && (b.composition_index ?? 0) === ci));
      flow.setTickets({ bundles: q > 0 ? [...rest, { bundle_key: k, composition_index: ci, quantity: q }] : rest });
    };

    for (const tier of pkg.pricing.tiers) {
      const q = qtyOf(tier.key);
      body.push(ticketRow(s, { key: tier.key, label: tier.name, price: tier.price_cents, qty: q, max: q + room, onChange: (v) => setTicket(tier.key, v) }));
    }
    for (const bundle of pkg.pricing.bundles ?? []) {
      bundle.compositions.forEach((composition, ci) => {
        const q = bundleQty(bundle.key, ci);
        const perBundle = Object.values(composition).reduce((a, b) => a + b, 0);
        body.push(
          ticketRow(s, {
            key: `${bundle.key}-${ci}`,
            label: `${bundle.name}: ${compositionWords(pkg, composition)}`,
            price: bundle.price_cents,
            qty: q,
            max: q + Math.floor(room / perBundle),
            onChange: (v) => setBundle(bundle.key, ci, v),
          })
        );
      });
    }

    // If what they have picked already contains a bundle, and that bundle is
    // cheaper than the same tickets bought one at a time, say so and offer to
    // make the swap. Nobody should pay more because they did not spot the
    // Family Pass. Entirely driven by the config: any bundle that beats its
    // own parts qualifies, for any venue.
    const saving = bestBundleSwap(pkg, sel);
    if (saving) {
      body.push(el('div', { class: 'swap' },
        el('div', {},
          el('b', { text: `Switch to ${saving.bundle.name}, save ${money(saving.saveCents)}` }),
          el('span', { class: 'swap__sub', text: `Same ${compositionWords(pkg, saving.composition)} — the pass is cheaper than the tickets separately.` })),
        el('button', {
          class: 'btn btn--primary btn--sm', type: 'button',
          onclick: () => applyBundleSwap(sel, saving),
        }, 'Switch')));
    }

    body.push(el('p', { class: 'muted mt-s', style: 'font-size:0.86rem', text: `${derived.total} player${derived.total === 1 ? '' : 's'} · max ${pkg.guests.max} per online booking` }));
    body.push(el('p', { class: 'notice' }, 'Every booking needs at least one full-paying adult (18+). Under-12s must be with one.'));
  } else {
    const total = s.selection.guests.adults + s.selection.guests.children;
    body.push(
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'groupSize', text: 'How many players?' }),
        el('input', {
          id: 'groupSize',
          type: 'number',
          min: pkg.guests.min,
          max: pkg.guests.max,
          value: total,
          oninput: (e) => {
            const n = Math.max(0, parseInt(e.target.value, 10) || 0);
            flow.setGuests({ adults: n, children: 0 });
          },
        })
      )
    );
    body.push(el('p', { class: 'muted', style: 'font-size:0.86rem', text: `Between ${pkg.guests.min} and ${pkg.guests.max} players.` }));
    body.push(el('p', { class: 'notice' }, 'Group package prices are confirmed with you after enquiry, and a deposit secures the booking. The figures shown here are placeholders.'));
  }

  const v = validateStep('guests', s);
  // Only once they have started choosing. On arrival the step is empty by
  // definition, and "choose at least one ticket" under a disabled Continue
  // reads as something already gone wrong.
  const started = isTicketed(pkg) ? flow.derivedGuests().total > 0 : (s.selection.guests.adults + s.selection.guests.children) > 0;
  if (!v.ok && started) body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, Object.values(v.errors)[0]));
  body.push(continueBtn('Continue', v.ok, () => advance(s, 'who')));

  const d = flow.derivedGuests();
  const summary = isTicketed(pkg) ? `${d.total} player${d.total === 1 ? '' : 's'}` : `${s.selection.guests.adults + s.selection.guests.children} players`;
  return stepShell(s, def, body, summary);
}

// -- step 3: when ---------------------------------------------------------
function stepWhen(s, def) {
  const body = [];
  const today = new Date().toISOString().slice(0, 10);
  body.push(
    el(
      'div',
      { class: 'field' },
      el('label', { for: 'bDate', text: 'Date' }),
      el('input', { id: 'bDate', type: 'date', min: today, value: s.selection.local_date ?? '', onchange: (e) => flow.selectDate(e.target.value) })
    )
  );

  if (s.availability.loading) body.push(rollingLine('Checking tee times…'));
  else if (s.selection.local_date && s.availability.slots.length === 0) {
    body.push(el('p', { class: 'callout' }, el('div', {}, 'Nothing free that day for this many players. Try another date, or fewer players.')));
  } else if (s.availability.slots.length) {
    const grid = el('div', { class: 'slot-grid' });
    for (const slot of s.availability.slots) {
      // `remaining` is how many more players would still fit after this party.
      // Under a course-full of spare room, the slot is filling up and says so —
      // with the same pin used on the progress line, and in words for anyone
      // who cannot see the colour.
      const tight = typeof slot.remaining === 'number' && slot.remaining <= TIGHT_SLOT;
      const sel = s.selection.local_start === slot.local_start;
      grid.append(
        el('button', {
          class: `slot ${sel ? 'is-sel' : ''}${tight ? ' slot--tight' : ''}`,
          type: 'button',
          'aria-label': tight ? `${hhmm(slot.local_start)} — only ${slot.remaining} places left` : hhmm(slot.local_start),
          onclick: () => { flow.selectSlot(slot.local_start); render(); },
        },
          el('span', { text: hhmm(slot.local_start) }),
          tight ? el('span', { class: 'slot__flag' }, flagSvg(10, 13)) : null)
      );
    }
    body.push(grid);
    if (s.availability.slots.some((x) => typeof x.remaining === 'number' && x.remaining <= TIGHT_SLOT)) {
      body.push(el('p', { class: 'muted mt-s', style: 'font-size:0.82rem', text: 'A pin marks a tee time that is filling up.' }));
    }
  }

  if (s.errors.local_start) body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, s.errors.local_start));
  body.push(continueBtn('Continue', Boolean(s.selection.local_start), () => advance(s, 'when')));

  const when = whenLabel(s.selection.local_date, s.selection.local_start);
  return stepShell(s, def, body, when);
}

// -- step 4: extras -------------------------------------------------------
function stepExtras(s, def) {
  const pkg = pkgOf(s);
  const body = [];
  for (const key of pkg?.addons ?? []) {
    const def = s.config.addons.find((a) => a.key === key);
    if (!def) continue;
    const on = s.selection.addons.some((a) => a.addon_key === key);
    body.push(
      el(
        'label',
        { class: 'addon-row' },
        el('input', {
          type: 'checkbox',
          checked: on,
          onchange: (e) => flow.setAddon(key, e.target.checked ? [{ variant_key: def.variants[0].key, quantity: 1 }] : []),
        }),
        el('span', {}, el('span', { class: 'a-name', text: def.name }), el('br'), el('span', { class: 'a-desc', text: addonDesc(key) })),
        el('span', { class: 'a-price', text: money(def.unit_price_cents) })
      )
    );
  }
  body.push(el('p', { class: 'notice mt-s' }, 'Add-on prices are placeholders until confirmed. Outside food or a cake can be arranged with prior permission.'));
  body.push(continueBtn('Continue', true, () => advance(s, 'extras')));
  const chosen = s.selection.addons.map((a) => s.config.addons.find((x) => x.key === a.addon_key)?.name).filter(Boolean);
  return stepShell(s, def, body, chosen.length ? chosen.join(', ') : 'None');
}

const addonDesc = (key) =>
  ({
    reserved_table: 'A spot in the seating area for cake and catch-ups.',
    drinks_package: 'Non-alcoholic beers, ciders, cocktails and soft drinks from the temperance bar.',
  })[key] ?? '';

// -- step 5: details ------------------------------------------------------
function stepDetails(s, def) {
  const body = [];
  const c = s.customer;
  const field = (id, label, type, value, oninput, placeholder) =>
    el('div', { class: 'field' }, el('label', { for: id, text: label }), el('input', { id, type, value: value ?? '', placeholder, oninput }));

  body.push(
    el(
      'div',
      { class: 'field-row' },
      field('bName', 'Name', 'text', c.name, (e) => flow.setCustomer({ name: e.target.value }), 'Sam'),
      field('bEmail', 'Email', 'email', c.email, (e) => flow.setCustomer({ email: e.target.value }), 'sam@email.com')
    )
  );
  body.push(field('bPhone', 'Mobile', 'tel', c.phone, (e) => flow.setCustomer({ phone: e.target.value }), '021 123 4567'));

  if (s.selection.package_key === 'birthday') {
    body.push(
      el(
        'div',
        { class: 'field-row' },
        field('cName', "Birthday child's name", 'text', ui.childName, (e) => { ui.childName = e.target.value; syncNotes(); }, 'Alex'),
        field('cAge', 'Age they are turning', 'number', ui.childAge, (e) => { ui.childAge = e.target.value; syncNotes(); }, '8')
      )
    );
  }

  body.push(
    el(
      'div',
      { class: 'field' },
      el('label', { for: 'bNotes', text: 'Anything we should know?' }),
      (() => {
        const ta = el('textarea', {
          id: 'bNotes',
          rows: 3,
          maxlength: 2000,
          placeholder: 'Accessibility needs, allergies, a surprise to keep quiet about…',
          oninput: (e) => { ui.freeText = e.target.value; syncNotes(); },
        });
        ta.value = ui.freeText ?? ''; // a textarea's text is its value, not an attribute
        return ta;
      })()
    )
  );

  // Shown BEFORE payment, not buried in the FAQ: the venue is up a staircase.
  body.push(
    el('div', { class: 'callout mt-s' }, el('div', {}, el('b', { text: 'Before you pay: ' }), 'we have no wheelchair access. WellyPutt is on Level 1 of an old building with no lift, and there is a big staircase from the street.'))
  );

  body.push(
    el(
      'label',
      { class: 'policy-check' },
      el('input', { type: 'checkbox', checked: ui.agreed, onchange: (e) => { ui.agreed = e.target.checked; render(); } }),
      el(
        'span',
        {},
        'I agree to the ',
        el('a', { class: 'textlink', href: '/faq.html#policies', target: '_blank', rel: 'noopener' }, 'terms'),
        '. Free cancellation up to 48 hours before (7 days for large groups in Nov/Dec). Under-12s must be with a full-paying adult. Arrivals 15+ minutes late may lose the booking at busy times.'
      )
    )
  );

  const detailsOk = validateStep('details', s).ok;
  const errs = validateStep('details', s).errors;
  if (!detailsOk && (c.name || c.phone)) {
    body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, Object.values(errs)[0]));
  }
  if (s.error) body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, s.error.message));

  body.push(
    el(
      'button',
      {
        class: 'btn btn--primary btn--block mt-m',
        type: 'button',
        disabled: !detailsOk || !ui.agreed || Boolean(s.busy),
        onclick: takeHold,
      },
      s.busy ? 'Lining it up…' : isGroup(s) ? 'Continue to deposit' : 'Sink it'
    )
  );

  return stepShell(s, def, body, c.name || '');
}

function syncNotes() {
  const bits = [];
  if (ui.childName || ui.childAge) bits.push(`Birthday child: ${ui.childName || 'TBC'}${ui.childAge ? `, turning ${ui.childAge}` : ''}`);
  if (ui.freeText) bits.push(ui.freeText);
  flow.setNotes({ notes: bits.join('\n') });
}

// ---- hold + payment -----------------------------------------------------
async function takeHold() {
  const s = flow.getState();
  if (!s.signed_in) {
    await flow.signIn();
    if (!flow.getState().signed_in) return;
  }
  await flow.refreshQuote();
  await flow.startPayment();
  render();
  revealOpenStep(); // the payment step replaces the form; show it
}

function payView(s) {
  const body = [];
  body.push(el('h3', { style: 'font-size:1.1rem', text: 'Payment' }));
  if (s.countdown.text) {
    body.push(el('p', { class: s.countdown.calm ? 'muted' : 'notice', text: `Your slot is held for ${s.countdown.text}.` }));
  }
  if (s.expired) {
    body.push(el('p', { class: 'callout' }, el('div', {}, 'Your hold expired. Nothing was charged.')));
    body.push(el('button', { class: 'btn btn--primary mt-m', type: 'button', onclick: async () => { await flow.restart({ keepSelection: true }); openStep('when'); } }, 'Start again'));
    return body;
  }
  body.push(el('p', { class: 'muted mt-s', text: `Amount due now: ${money(s.payment?.amount_cents ?? s.quote?.charge_now_cents ?? 0)}` }));

  if (clientConfig.payments_adapter === 'fake') {
    body.push(
      el('div', { class: 'notice mt-s' }, 'Demo mode: no real payment processor is configured, so this button stands in for the card form and completes the booking the way a real payment webhook would.')
    );
    body.push(
      el('button', { class: 'btn btn--primary btn--block mt-m', type: 'button', disabled: ui.paying, onclick: demoPay }, ui.paying ? 'Rolling…' : 'Sink it (demo)')
    );
  } else {
    body.push(el('div', { id: 'payment-element', class: 'mt-s' }));
    body.push(el('div', { class: 'notice mt-s' }, 'Card payment has not been exercised against a live processor yet.'));
  }
  body.push(el('button', { class: 'btn btn--ghost btn--sm mt-s', type: 'button', onclick: async () => { await flow.abandon(); openStep('when'); } }, 'Release my slot'));
  if (s.error) body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, s.error.message));
  return body;
}

async function demoPay() {
  ui.paying = true;
  render();
  try {
    const id = flow.getState().hold.booking.id;
    await client.request('POST', '/dev/simulate-payment', { body: { booking_id: id } });
    await flow.completePayment();
    revealOpenStep(); // and the confirmation replaces that
  } catch (err) {
    announce(err.message ?? 'Payment could not be completed');
  } finally {
    ui.paying = false;
    render();
  }
}

// ---- summary ------------------------------------------------------------
function summaryView(s) {
  const pkg = pkgOf(s);
  const d = flow.derivedGuests();
  const who = pkg && isTicketed(pkg) ? (d.total ? `${d.total} player${d.total === 1 ? '' : 's'}` : 'Not set') : s.selection.package_key ? `${s.selection.guests.adults + s.selection.guests.children} players` : 'Not set';
  const when = s.selection.local_date ? whenLabel(s.selection.local_date, s.selection.local_start) : 'Not set';
  const extras = s.selection.addons.map((a) => s.config?.addons?.find((x) => x.key === a.addon_key)?.name).filter(Boolean);
  const total = s.quote?.total_cents ?? 0;

  // A scorecard: one ruled row per choice, filled in as the round is played,
  // and the card total at the foot. The per-line prices come from the server's
  // quote, never from anything worked out here.
  const placeholder = isGroup(s);
  const lineFor = (key) => (s.quote?.lines ?? []).filter((l) => l.kind === key);
  const ticketTotal = lineFor('ticket').reduce((n, l) => n + l.line_total_cents, 0);
  const addonTotal = lineFor('addon').reduce((n, l) => n + l.line_total_cents, 0);

  const card = el('dl', { class: 'scorecard' });
  const row = (label, value, amount, empty) => {
    card.append(el('div', { class: `scorecard__row${empty ? ' scorecard__row--empty' : ''}` },
      el('dt', { text: label }),
      el('dd', { class: 'val' }, value, amount != null && placeholder ? el('span', { class: 'ph-tag', text: 'Placeholder' }) : null),
      amount != null ? el('dd', { class: 'amt', text: money(amount) }) : null));
  };
  // The round's name only. Its price is the card total at the foot, and
  // printing it twice invited the two numbers to disagree the moment an
  // add-on appeared.
  row('Round', pkg?.name ?? 'Not chosen yet', null, !pkg);
  row('Players', who, null, who === 'Not set');
  row('Tee time', when, null, when === 'Not set');
  if (extras.length || (pkg?.addons?.length ?? 0) > 0) {
    row('Extras', extras.length ? extras.join(', ') : 'None', addonTotal || null, !extras.length);
  }

  const content = el(
    'div',
    { class: 'gift-summary__content' },
    el('div', { class: 'card-head' }, el('h3', { text: 'Your card' }), el('span', { text: 'WellyPutt' })),
    card,
    el('div', { class: 'scorecard__total' },
      el('span', { text: 'Your card' }),
      el('b', { text: money(total) })),
    s.quote?.tax_cents
      ? el('p', { class: 'muted', style: 'font-size:0.78rem;margin-top:8px', text: `Includes GST of ${money(s.quote.tax_cents)}` })
      : el('p', { class: 'muted', style: 'font-size:0.78rem;margin-top:8px', text: 'Prices are GST-inclusive.' }),
    el('p', { class: 'muted', style: 'font-size:0.76rem;margin-top:8px', text: isGroup(s) ? 'Group prices are confirmed after enquiry; a deposit secures the booking.' : 'Full payment is taken now.' }),
    s.quote_error ? el('p', { class: 'notice mt-s' }, s.quote_error.message) : null
  );

  const bar = el('button', { class: 'gift-summary__bar', type: 'button', 'aria-expanded': 'false', onclick: (e) => {
    const open = $('#summary').classList.toggle('expanded');
    e.currentTarget.setAttribute('aria-expanded', open ? 'true' : 'false');
  } }, el('span', { text: `Your card · ${money(total)}` }), el('span', { class: 'chev', text: '▾' }));

  return [bar, content];
}

// ---- confirmed ----------------------------------------------------------
function confirmedView(s) {
  const b = s.booking;
  const dl = el('dl');
  const row = (k, v) => { dl.append(el('dt', { text: k }), el('dd', { text: v })); };
  row('Reference', b.ref);
  row('When', whenLabel(b.local_date, b.local_start));
  row('Players', String(b.guests.total));
  row('Paid', money(b.paid_cents));
  return [
    // The ball drops into the cup: the one flourish in the flow, at the one
    // moment it is earned.
    el('div', { class: 'sunk-mark' },
      el('span', { class: 'sunk-mark__cup' }),
      el('span', { class: 'sunk-mark__ball' }, ballSvg(19))),
    el('h2', { class: 'h-lg', text: "Hole in one! You're booked." }),
    el('p', { class: 'lead mt-s center', style: 'margin-inline:auto', text: `Quote ${b.ref} if you need to get in touch. A confirmation email is on its way.` }),
    puttTrack(flow.getState(), { sunk: true }),
    dl,
    el(
      'div',
      { class: 'flex-cta', style: 'justify-content:center' },
      el('a', { class: 'btn btn--primary', href: '/the-course.html' }, 'See the course'),
      el('a', { class: 'btn btn--ghost', href: '/' }, 'Back to home')
    ),
    sneakPeek(),
  ];
}

// A look at what they have just booked. The brief asked for the tour reel if
// one exists in assets; the venue has not shipped one, so this shows three of
// the actual holes instead and the reel slots straight in when it arrives.
const PEEK_HOLES = [
  { src: '/assets/img/hole-windmill.webp', caption: 'The Windmill' },
  { src: '/assets/img/hole-harbourmonster.webp', caption: 'Harbour Monster' },
  { src: '/assets/img/hole-cablecar.webp', caption: 'The Cable Car' },
];
function sneakPeek() {
  return el('div', { class: 'peek' },
    el('p', { class: 'peek__head', text: 'A look at what you are in for' }),
    el('div', { class: 'peek__strip' },
      PEEK_HOLES.map((h) => el('figure', {},
        el('img', { src: h.src, alt: h.caption, loading: 'lazy', width: 400, height: 300 }),
        el('figcaption', { text: h.caption })))));
}

// ---- top-level render ---------------------------------------------------
// Every state change rebuilds the open step, which would otherwise throw away
// the field the customer is typing in. Remember where the caret was and put it
// back, so live validation costs nothing in usability.
function withFocusKept(paint) {
  const active = document.activeElement;
  const id = active?.id;
  const start = active?.selectionStart ?? null;
  const end = active?.selectionEnd ?? null;
  paint();
  if (!id) return;
  const again = document.getElementById(id);
  if (!again || again === document.activeElement) return;
  again.focus({ preventScroll: true });
  if (start !== null && typeof again.setSelectionRange === 'function') {
    try { again.setSelectionRange(start, end); } catch { /* not a text input */ }
  }
}

function render() {
  withFocusKept(paintAll);
}

function paintAll() {
  const s = flow.getState();
  const steps = $('#steps');
  const summary = $('#summary');
  const confirm = $('#confirm');

  if (s.step === 'confirmed' && s.booking) {
    $('#bookLayout').classList.add('hidden');
    confirm.classList.remove('hidden');
    confirm.replaceChildren(...confirmedView(s));
    return;
  }

  if (!s.ready) {
    steps.replaceChildren(rollingLine('Getting the course ready…'));
    summary.replaceChildren();
    return;
  }

  if (s.step === 'pay') {
    steps.replaceChildren(
      puttTrack(s),
      el('div', { class: 'gift-step is-open' }, el('div', { class: 'gift-step__body' }, payView(s))));
    summary.replaceChildren(...summaryView(s));
    return;
  }

  const defs = stepsFor(s);
  // Number by position, so skipping the extras step never leaves a gap.
  const nodes = defs.map((raw, i) => {
    const def = { ...raw, n: i + 1 };
    if (def.id === 'what') return stepWhat(s, def);
    if (def.id === 'who') return stepWho(s, def);
    if (def.id === 'when') return stepWhen(s, def);
    if (def.id === 'extras') return stepExtras(s, def);
    return stepDetails(s, def);
  });
  steps.replaceChildren(puttTrack(s), ...nodes);
  summary.replaceChildren(...summaryView(s));
}

// ---- boot ---------------------------------------------------------------
async function boot() {
  client = createClient({ baseUrl: '' });
  try {
    clientConfig = await client.getClientConfig();
  } catch {
    /* defaults are fine: the flow still works, payment just shows demo mode */
  }

  flow = createBookingFlow({
    client,
    storage: window.localStorage,
    auth: { signIn },
  });

  flow.on('state', render);
  flow.on('announce', announce);
  flow.on('slot-unavailable', () => { ui.open = 'when'; revealOpenStep(); });
  flow.on('expired', () => announce('Your hold has expired.'));

  await flow.init();

  // Deep link from the site: /app/?package=birthday
  const wanted = new URLSearchParams(location.search).get('package');
  const s = flow.getState();
  if (wanted && s.packages.some((p) => p.key === wanted)) {
    await flow.selectPackage(wanted, { advance: false });
    ui.done.add('what');
    ui.open = 'who';
  }
  render();
}

// The venue chooses its own sign-in. Dev adapter locally; Firebase in production.
async function signIn() {
  if (clientConfig.auth_adapter === 'dev') {
    const { email, name } = flow.getState().customer;
    return btoa(JSON.stringify({ uid: `dev-${email || name || 'guest'}`, email: email || null, role: 'customer' }));
  }
  const appMod = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js');
  const authMod = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js');
  const fb = appMod.initializeApp(clientConfig.firebase_web_config);
  const cred = await authMod.signInWithPopup(authMod.getAuth(fb), new authMod.GoogleAuthProvider());
  return cred.user.getIdToken();
}

boot();
