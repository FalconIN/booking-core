// The Witching Hour — booking flow (the venue's own frontend).
//
// All logic, validation, server quotes, holds and the single countdown come
// from the core headless controller (/core-web/flow.js); this file only renders
// and owns the step ORDER. The Witching Hour is LOCATION-FIRST: pick a site,
// then the course or deal, then a slot, then players. Availability and price
// are per-package in the engine, so the course/deal is chosen before the date —
// a faithful read of the brief's "location -> date -> time -> tickets ->
// course/deal", kept bookable on the real engine.
//
// Every price shown is the server's. Nothing here computes money.

import { createClient } from '/core-web/client.js';
import { createBookingFlow, validateStep, isTicketed } from '/core-web/flow.js';

const $ = (sel) => document.querySelector(sel);
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const announce = (t) => { const l = $('#live'); if (l) l.textContent = t; };
const WHicon = (name) => (window.WH && window.WH.icon ? window.WH.icon(name) : document.createTextNode(''));

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid);
  return n;
};

// ---- dates (format only; never hand a venue-local string to new Date()) ----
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

// ---- venue model ---------------------------------------------------------
// Locations are a venue concept (the engine has none): each is one resource,
// and a package belongs to a site by its key prefix.
const LOCATIONS = [
  { id: 'brewtown', prefix: 'bt_', name: 'Haunting Hutt', place: 'Brewtown, Upper Hutt', scene: 'witch',
    blurb: 'Two courses under one roof: the family-friendly Classic and the 15+ XXX. Play either, or all 26 holes as a Combo.' },
  { id: 'wgtn_city', prefix: 'wc_', name: 'Scary City', place: 'Te Aro, Wellington', scene: 'ghost',
    blurb: '13 haunted holes in the heart of town — perfect for a date night or an after-work fright.' },
];
const locationOf = (key) => LOCATIONS.find((l) => String(key ?? '').startsWith(l.prefix)) ?? null;

function splitName(fullName) {
  const m = /^(.*?)\s*\((.*)\)\s*$/.exec(String(fullName ?? ''));
  return m ? { name: m[1].trim(), sub: m[2].trim() } : { name: String(fullName ?? ''), sub: '' };
}
function priceLabel(pkg) {
  if (pkg.pricing.model === 'flat') return money(pkg.pricing.flat_cents);
  const min = Math.min(...pkg.pricing.tiers.map((t) => t.price_cents));
  return 'from ' + money(min);
}
const addonDesc = (key) => ({
  cocktail: 'A themed drink from the temperance-and-spirits bar.',
  lolly_bag: 'Trick-or-treat sweets for the trip home.',
}[key] ?? '');

// ---- step model ----------------------------------------------------------
const STEP_DEFS = [
  { id: 'location', title: 'Choose your haunt', short: 'Site' },
  { id: 'experience', title: 'Course or deal', short: 'What' },
  { id: 'when', title: 'Pick a slot', short: 'When' },
  { id: 'players', title: "Who's brave enough?", short: 'Players' },
  { id: 'extras', title: 'Add to the dark', short: 'Extras' },
  { id: 'details', title: 'Your details', short: 'Details' },
];

const ui = { open: 'location', done: new Set(), agreed: false, ageConfirmed: false, freeText: '', paying: false, calMonth: null };

let flow;
let client;
let clientConfig = { auth_adapter: 'dev', payments_adapter: 'fake' };

const pkgOf = (s) => s.packages.find((p) => p.key === s.selection.package_key) ?? null;
const packagesAt = (s) => (ui.location ? s.packages.filter((p) => p.key.startsWith(ui.location.prefix)) : []);
const needsAgeConfirm = (pkg) => Boolean(pkg && pkg.min_age); // XXX (min_age 15); advisory, UI-enforced

function stepsFor(s) {
  const pkg = pkgOf(s);
  return STEP_DEFS.filter((st) => (st.id === 'extras' ? (pkg?.addons?.length ?? 0) > 0 : true));
}

// ---- navigation ----------------------------------------------------------
function openStep(id) { ui.open = id; render(); revealOpenStep(); }
function advance(s, from) {
  ui.done.add(from);
  const order = stepsFor(s).map((x) => x.id);
  ui.open = order[order.indexOf(from) + 1] ?? from;
  render();
  revealOpenStep();
}
function revealOpenStep() {
  requestAnimationFrame(() => {
    const open = $('.flow-step.is-open') ?? $('#confirm:not(.hidden)');
    if (!open) return;
    const headerH = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header-h'), 10) || 72;
    const top = open.getBoundingClientRect().top + window.scrollY - headerH - 14;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: Math.max(0, top), behavior: still ? 'auto' : 'smooth' });
  });
}

// ---- progress rail -------------------------------------------------------
function rail(s) {
  const defs = stepsFor(s);
  const order = defs.map((d) => d.id);
  const atIndex = Math.max(0, order.indexOf(ui.open));
  const row = el('div', { class: 'rail' });
  defs.forEach((d, i) => {
    const done = ui.done.has(d.id) && i < atIndex;
    const now = i === atIndex;
    const cls = `rail__node ${done ? 'is-done' : ''} ${now ? 'is-now' : ''} ${done ? 'rail__node--btn' : ''}`;
    const inner = [el('b', { text: String(i + 1) }), el('span', { text: d.short })];
    row.append(done
      ? el('button', { class: cls, type: 'button', 'aria-label': `Back to ${d.short}`, onclick: () => openStep(d.id) }, ...inner)
      : el('span', { class: cls, 'aria-current': now ? 'step' : null }, ...inner));
  });
  return row;
}

// ---- step shell ----------------------------------------------------------
// Only the open step is ever passed in now (paintAll renders one stage at a
// time), so this just lays out that single card plus a Back control.
function stepShell(s, def, n, body) {
  const defs = stepsFor(s);
  const idx = defs.findIndex((d) => d.id === def.id);
  const back = idx > 0
    ? el('button', { class: 'step-back', type: 'button', 'aria-label': `Back to ${defs[idx - 1].short}`, onclick: () => openStep(defs[idx - 1].id) }, '←')
    : null;
  const card = el('div', { class: 'flow-step is-open' });
  card.append(
    el('div', { class: 'flow-step__head' }, back, el('span', { class: 'flow-step__n', text: String(n) }), el('h3', { text: def.title })),
    el('div', { class: 'flow-step__body' }, ...(Array.isArray(body) ? body : [body]))
  );
  return card;
}
function continueBtn(label, enabled, onClick) {
  return el('button', { class: 'btn btn--primary mt-m', type: 'button', disabled: !enabled, onclick: onClick }, label);
}

// -- step: location --------------------------------------------------------
function stepLocation(s, def, n) {
  const grid = el('div', { class: 'opt-grid opt-grid--2' });
  for (const loc of LOCATIONS) {
    const sel = ui.location?.id === loc.id;
    grid.append(el('button', { class: `opt ${sel ? 'is-sel' : ''}`, type: 'button', onclick: () => chooseLocation(loc) },
      el('span', { class: 'opt__scene' + (loc.scene === 'ghost' ? ' opt__scene--purple' : '') }, WHicon(loc.scene)),
      el('span', { class: 'name', text: loc.name }),
      el('span', { class: 'sub', text: loc.place }),
      el('span', { class: 'sub', style: 'margin-top:4px', text: loc.blurb })));
  }
  return stepShell(s, def, n, [grid, continueBtn('Continue', Boolean(ui.location), () => advance(s, 'location'))], ui.location?.name);
}
function chooseLocation(loc) {
  const changed = ui.location?.id !== loc.id;
  ui.location = loc;
  if (changed) {
    // Changing site invalidates any course/deal already picked for the other one.
    ['experience', 'when', 'players', 'extras', 'details'].forEach((id) => ui.done.delete(id));
  }
  render();
}

// -- step: experience (course or deal) ------------------------------------
function experienceOpt(s, pkg) {
  const { name, sub } = splitName(pkg.name);
  const off = pkg.available === false;
  const sel = s.selection.package_key === pkg.key;
  const tags = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:2px' });
  if (pkg.min_age) tags.append(el('span', { class: 'tag tag--pink', text: pkg.min_age + '+' }));
  if (off) tags.append(el('span', { class: 'tag tag--off', text: 'Currently unavailable' }));
  return el('button', {
    class: `opt ${sel ? 'is-sel' : ''} ${off ? 'is-off' : ''}`,
    type: 'button', disabled: off, 'aria-disabled': off ? 'true' : null,
    onclick: off ? null : () => chooseExperience(s, pkg),
  },
    el('div', { style: 'display:flex;justify-content:space-between;gap:10px;align-items:baseline' },
      el('span', { class: 'name', text: name }),
      el('span', { class: 'price', text: off ? '—' : priceLabel(pkg) })),
    sub ? el('span', { class: 'sub', text: sub }) : null,
    tags.childNodes.length ? tags : null);
}
function stepExperience(s, def, n) {
  if (!ui.location) return stepShell(s, def, n, [el('p', { class: 'muted', text: 'Choose a site first.' })], '');
  const list = packagesAt(s);
  const rounds = list.filter((p) => isTicketed(p));
  const deals = list.filter((p) => !isTicketed(p));
  const body = [];
  if (rounds.length) {
    body.push(el('p', { class: 'group-label', text: 'Courses' }));
    const g = el('div', { class: 'opt-grid opt-grid--courses' });
    rounds.forEach((p) => g.append(experienceOpt(s, p)));
    body.push(g);
  }
  if (deals.length) {
    body.push(el('p', { class: 'group-label', text: 'Deals' }));
    const g = el('div', { class: 'opt-grid' });
    deals.forEach((p) => g.append(experienceOpt(s, p)));
    body.push(g);
  }
  body.push(continueBtn('Continue', Boolean(pkgOf(s)), () => advance(s, 'experience')));
  return stepShell(s, def, n, body, pkgOf(s) ? splitName(pkgOf(s).name).name : '');
}
async function chooseExperience(s, pkg) {
  await flow.selectPackage(pkg.key, { advance: false });
  ['when', 'players', 'extras', 'details'].forEach((id) => ui.done.delete(id));
  ui.ageConfirmed = false;
  flow.refreshQuote();
  render();
}

// -- step: when ------------------------------------------------------------
function stepWhen(s, def, n) {
  const body = [];
  if (!pkgOf(s)) return stepShell(s, def, n, [el('p', { class: 'muted', text: 'Pick a course or deal first.' })], '');
  body.push(el('p', { class: 'cal__label', text: s.selection.local_date ? whenLabel(s.selection.local_date) : 'Choose a date' }));
  body.push(calendarView(s));

  if (s.availability.loading) body.push(rollingLine('Checking the crypt for free times…'));
  else if (s.selection.local_date && s.availability.slots.length === 0) {
    body.push(el('div', { class: 'notice notice--warn', text: 'Nothing free that day for this one. Closed Mondays, and some deals only run in a set window — try another date.' }));
  } else if (s.availability.slots.length) {
    const grid = el('div', { class: 'slot-grid' });
    for (const slot of s.availability.slots) {
      const tight = typeof slot.remaining === 'number' && slot.remaining <= 8;
      const sel = s.selection.local_start === slot.local_start;
      grid.append(el('button', {
        class: `slot ${sel ? 'is-sel' : ''}${tight ? ' slot--tight' : ''}`,
        type: 'button',
        'aria-label': tight ? `${hhmm(slot.local_start)} — filling up` : hhmm(slot.local_start),
        onclick: () => { flow.selectSlot(slot.local_start); render(); },
      }, hhmm(slot.local_start)));
    }
    body.push(grid);
  }
  if (s.errors.local_start) body.push(el('div', { class: 'notice', text: s.errors.local_start }));
  body.push(continueBtn('Continue', Boolean(s.selection.local_start), () => advance(s, 'when')));
  return stepShell(s, def, n, body, whenLabel(s.selection.local_date, s.selection.local_start));
}
// A themed month calendar, in place of the native date input (which renders in
// the OS style and breaks the mood). Past dates and the venue's closed days
// (weekdays not in the package's availability, e.g. Mondays) are greyed out, so
// only bookable days are clickable. Dates are plain YYYY-MM-DD venue-local.
const CAL_WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad2(m + 1)}-${pad2(d)}`;

function calendarView(s) {
  const pkg = pkgOf(s);
  const openDays = new Set(pkg?.availability?.days ?? ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  const maxAdvance = pkg?.availability?.max_advance_days ?? 180;
  const now = new Date();
  const todayStr = ymd(now.getFullYear(), now.getMonth(), now.getDate());
  const maxD = new Date(now.getFullYear(), now.getMonth(), now.getDate() + maxAdvance);
  const maxStr = ymd(maxD.getFullYear(), maxD.getMonth(), maxD.getDate());

  if (!ui.calMonth) {
    const base = s.selection.local_date ? s.selection.local_date.split('-').map(Number) : [now.getFullYear(), now.getMonth() + 1];
    ui.calMonth = { y: base[0], m: base[1] - 1 };
    // Nothing bookable left this month (e.g. the 30th is a closed Monday)?
    // Open on next month so the first view isn't a wall of greyed-out days.
    if (!s.selection.local_date) {
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      let anyLeft = false;
      for (let d = now.getDate(); d <= last && !anyLeft; d++) anyLeft = openDays.has(CAL_WK[new Date(now.getFullYear(), now.getMonth(), d).getDay()]);
      if (!anyLeft) ui.calMonth = now.getMonth() === 11 ? { y: now.getFullYear() + 1, m: 0 } : { y: now.getFullYear(), m: now.getMonth() + 1 };
    }
  }
  const { y, m } = ui.calMonth;
  const startOffset = (new Date(y, m, 1).getDay() + 6) % 7; // Monday-first
  const daysInMonth = new Date(y, m + 1, 0).getDate();

  const prevDisabled = y < now.getFullYear() || (y === now.getFullYear() && m <= now.getMonth());
  const nextFirst = m === 11 ? ymd(y + 1, 0, 1) : ymd(y, m + 1, 1);
  const nextDisabled = nextFirst > maxStr;
  const goPrev = () => { ui.calMonth = m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 }; render(); };
  const goNext = () => { ui.calMonth = m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 }; render(); };

  const cells = [];
  for (let i = 0; i < startOffset; i++) cells.push(el('span', { class: 'cal__cell cal__cell--empty' }));
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = ymd(y, m, d);
    const open = openDays.has(CAL_WK[new Date(y, m, d).getDay()]);
    const selectable = ds >= todayStr && ds <= maxStr && open;
    const isSel = s.selection.local_date === ds;
    const isToday = ds === todayStr;
    const base = `cal__cell cal__day${isToday ? ' is-today' : ''}`;
    if (selectable) {
      cells.push(el('button', { type: 'button', class: `${base}${isSel ? ' is-sel' : ''}`, 'aria-label': ds, 'aria-pressed': isSel ? 'true' : 'false', onclick: () => { flow.selectDate(ds); render(); } }, String(d)));
    } else {
      cells.push(el('span', { class: `${base} is-off`, 'aria-disabled': 'true' }, String(d)));
    }
  }

  return el('div', { class: 'cal' },
    el('div', { class: 'cal__head' },
      el('button', { type: 'button', class: 'cal__nav', 'aria-label': 'Previous month', disabled: prevDisabled, onclick: goPrev }, '‹'),
      el('span', { class: 'cal__month', text: `${CAL_MONTHS[m]} ${y}` }),
      el('button', { type: 'button', class: 'cal__nav', 'aria-label': 'Next month', disabled: nextDisabled, onclick: goNext }, '›')),
    el('div', { class: 'cal__week' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => el('span', { class: 'cal__wd', text: w }))),
    el('div', { class: 'cal__grid' }, cells));
}

function rollingLine(label) {
  return el('p', { class: 'rolling' }, el('span', { class: 'mote-dot' }), el('span', { text: label }));
}

// -- step: players ---------------------------------------------------------
function ticketRow(label, price, qty, max, onChange) {
  return el('div', { class: 'ticket-row' },
    el('div', {}, el('div', { class: 't-name', text: label }), el('div', { class: 't-price', text: money(price) + ' each' })),
    el('div', { class: 'stepper' },
      el('button', { type: 'button', 'aria-label': `One fewer ${label}`, disabled: qty <= 0, onclick: () => onChange(qty - 1) }, el('span', { text: '−' })),
      el('span', { class: 'qty', text: String(qty), 'aria-live': 'polite' }),
      el('button', { type: 'button', 'aria-label': `One more ${label}`, disabled: qty >= max, onclick: () => onChange(qty + 1) }, el('span', { text: '+' }))));
}
function stepPlayers(s, def, n) {
  const pkg = pkgOf(s);
  if (!pkg) return stepShell(s, def, n, [el('p', { class: 'muted', text: 'Pick a course or deal first.' })], '');
  const body = [];

  if (isTicketed(pkg)) {
    const sel = s.selection;
    const qtyOf = (k) => sel.tickets.find((t) => t.tier_key === k)?.quantity ?? 0;
    const derived = flow.derivedGuests();
    const room = Math.max(0, pkg.guests.max - derived.total);
    const setTicket = (k, q) => {
      const rest = sel.tickets.filter((t) => t.tier_key !== k);
      flow.setTickets({ tickets: q > 0 ? [...rest, { tier_key: k, quantity: q }] : rest });
    };
    for (const tier of pkg.pricing.tiers) {
      const q = qtyOf(tier.key);
      body.push(ticketRow(tier.name, tier.price_cents, q, q + room, (v) => setTicket(tier.key, v)));
    }
    body.push(el('p', { class: 'muted mt-s', style: 'font-size:0.86rem', text: `${derived.total} player${derived.total === 1 ? '' : 's'} · max ${pkg.guests.max} per online booking` }));
  } else {
    // Flat deals are a fixed party; the headcount is set from the deal and
    // reserves that many places.
    const size = pkg.guests.min;
    body.push(el('p', { class: 'notice', text: `This deal is for ${size} player${size === 1 ? '' : 's'}. The price is fixed — ${money(pkg.pricing.flat_cents)} total.` }));
  }

  // The 15+ gate (advisory, UI-enforced). XXX requires a confirmation; Combo
  // includes the XXX half so it carries a softer note.
  if (needsAgeConfirm(pkg)) {
    body.push(el('label', { class: 'policy-check' },
      el('input', { type: 'checkbox', checked: ui.ageConfirmed, onchange: (e) => { ui.ageConfirmed = e.target.checked; render(); } }),
      el('span', {}, el('b', { text: `${pkg.min_age}+ only. ` }), `Everyone playing the ${splitName(pkg.name).name} is ${pkg.min_age} or over. If anyone is under ${pkg.min_age}, choose the Classic or City course instead.`)));
  } else if (pkg.key === 'bt_combo') {
    body.push(el('div', { class: 'notice notice--pink', text: 'Heads up: the Combo includes the 15+ XXX course. If anyone in your group is under 15, they can only play the Classic half.' }));
  }

  const v = validateStep('guests', s);
  const started = isTicketed(pkg) ? flow.derivedGuests().total > 0 : true;
  if (!v.ok && started) body.push(el('div', { class: 'notice', text: Object.values(v.errors)[0] }));
  const ok = v.ok && (!needsAgeConfirm(pkg) || ui.ageConfirmed);
  body.push(continueBtn('Continue', ok, () => advance(s, 'players')));

  const d = flow.derivedGuests();
  const summary = isTicketed(pkg) ? `${d.total} player${d.total === 1 ? '' : 's'}` : `${pkg.guests.min} player${pkg.guests.min === 1 ? '' : 's'}`;
  return stepShell(s, def, n, body, summary);
}

// -- step: extras ----------------------------------------------------------
function stepExtras(s, def, n) {
  const pkg = pkgOf(s);
  const body = [];
  for (const key of pkg?.addons ?? []) {
    const ad = s.config.addons.find((a) => a.key === key);
    if (!ad) continue;
    const on = s.selection.addons.some((a) => a.addon_key === key);
    body.push(el('label', { class: 'ticket-row', style: 'cursor:pointer' },
      el('div', { style: 'display:flex;gap:12px;align-items:flex-start' },
        el('input', { type: 'checkbox', checked: on, style: 'margin-top:4px;width:18px;height:18px;accent-color:var(--neon)',
          onchange: (e) => { flow.setAddon(key, e.target.checked ? [{ variant_key: ad.variants[0].key, quantity: 1 }] : []); render(); } }),
        el('div', {}, el('div', { class: 't-name', text: ad.name }), el('div', { class: 't-price', text: addonDesc(key) }))),
      el('span', { class: 'price', style: 'font-size:1.1rem', text: money(ad.unit_price_cents) })));
  }
  body.push(el('p', { class: 'muted mt-s', style: 'font-size:0.84rem', text: 'Optional.' }));
  body.push(continueBtn('Continue', true, () => advance(s, 'extras')));
  const chosen = s.selection.addons.map((a) => s.config.addons.find((x) => x.key === a.addon_key)?.name).filter(Boolean);
  return stepShell(s, def, n, body, chosen.length ? chosen.join(', ') : 'None');
}

// -- step: details ---------------------------------------------------------
function stepDetails(s, def, n) {
  const body = [];
  const c = s.customer;
  const field = (id, label, type, value, oninput, placeholder) =>
    el('div', { class: 'field' }, el('label', { for: id, text: label }), el('input', { id, type, value: value ?? '', placeholder, oninput }));

  body.push(el('div', { class: 'field-row' },
    field('bName', 'Name', 'text', c.name, (e) => flow.setCustomer({ name: e.target.value }), 'Morticia'),
    field('bEmail', 'Email', 'email', c.email, (e) => flow.setCustomer({ email: e.target.value }), 'you@example.com')));
  body.push(field('bPhone', 'Mobile', 'tel', c.phone, (e) => flow.setCustomer({ phone: e.target.value }), '021 123 4567'));
  body.push(el('div', { class: 'field' },
    el('label', { for: 'bNotes', text: 'Anything we should know?' }),
    (() => {
      const ta = el('textarea', { id: 'bNotes', rows: 3, maxlength: 2000, placeholder: 'Accessibility needs, a birthday, how brave you are…', oninput: (e) => { ui.freeText = e.target.value; flow.setNotes({ notes: e.target.value }); } });
      ta.value = ui.freeText ?? '';
      return ta;
    })()));

  // Pre-payment info — the brief's required warnings, shown before paying.
  body.push(prePaymentPanel());

  body.push(el('label', { class: 'policy-check' },
    el('input', { type: 'checkbox', checked: ui.agreed, onchange: (e) => { ui.agreed = e.target.checked; render(); } }),
    el('span', {}, 'I’ve read the ', el('a', { class: 'textlink', href: '/faq.html', target: '_blank', rel: 'noopener' }, 'house rules'), ' and the warnings above. No refunds if it’s too scary.')));

  const dv = validateStep('details', s);
  if (!dv.ok && (c.name || c.phone)) body.push(el('div', { class: 'notice', text: Object.values(dv.errors)[0] }));
  if (s.error) body.push(el('div', { class: 'notice', text: s.error.message }));

  body.push(el('button', { class: 'btn btn--primary btn--block mt-m', type: 'button', disabled: !dv.ok || !ui.agreed || Boolean(s.busy), onclick: takeHold },
    s.busy ? 'Summoning your slot…' : 'Pay & lock it in'));
  return stepShell(s, def, n, body, c.name || '');
}
function prePaymentPanel() {
  const rules = (window.WH && window.WH.rules) || [];
  const wrap = el('div', { class: 'notice notice--warn', style: 'margin-top:16px' });
  wrap.append(el('b', { text: 'Before you pay' }));
  const ul = el('ul', { style: 'margin:8px 0 0;padding-left:18px;display:grid;gap:4px' });
  (rules.length ? rules : [
    { title: 'Strobe hole', text: 'epilepsy — tell staff' },
    { title: 'Uneven floor', text: 'closed-toe shoes advised' },
    { title: 'Don’t touch the props' }, { title: 'No dogs' }, { title: 'Fog not guaranteed' },
    { title: 'No refunds if too scary' },
  ]).forEach((r) => ul.append(el('li', { style: 'font-size:0.86rem;color:var(--muted)' }, el('b', { text: r.title }), r.text ? ` — ${r.text}` : '')));
  wrap.append(ul);
  return wrap;
}

// ---- hold + payment ------------------------------------------------------
async function takeHold() {
  const s = flow.getState();
  if (!s.signed_in) { await flow.signIn(); if (!flow.getState().signed_in) return; }
  await flow.refreshQuote();
  await flow.startPayment();
  render();
  revealOpenStep();
}
function payView(s) {
  const body = [el('h3', { style: 'font-family:var(--font-body);font-weight:800;font-size:1.2rem', text: 'Payment' })];
  if (s.expired) {
    body.push(el('div', { class: 'notice notice--warn', text: 'Your hold expired — nothing was charged.' }));
    body.push(el('button', { class: 'btn btn--primary mt-m', type: 'button', onclick: async () => { await flow.restart({ keepSelection: true }); openStep('when'); } }, 'Start again'));
    return body;
  }
  if (s.countdown.text) body.push(el('p', { class: 'countdown' + (s.countdown.calm ? '' : ' is-urgent'), text: `Your slot is held for ${s.countdown.text}.` }));
  body.push(el('p', { class: 'muted mt-s amount-due', text: `Amount due now: ${money(s.payment?.amount_cents ?? s.quote?.charge_now_cents ?? s.quote?.total_cents ?? 0)}` }));
  if (clientConfig.payments_adapter === 'fake') {
    body.push(el('div', { class: 'notice mt-s', text: 'Demo mode: no real card is charged. This button stands in for the card form and confirms the booking exactly as a real payment webhook would.' }));
    body.push(el('button', { class: 'btn btn--primary btn--block mt-m pay-btn', type: 'button', disabled: ui.paying, onclick: demoPay }, ui.paying ? 'Conjuring…' : 'Pay now (demo)'));
  } else {
    body.push(el('div', { id: 'payment-element', class: 'mt-s' }));
  }
  body.push(el('button', { class: 'btn btn--ghost btn--sm mt-s', type: 'button', onclick: async () => { await flow.abandon(); openStep('when'); } }, 'Release my slot'));
  if (s.error) body.push(el('div', { class: 'notice pay-error', text: s.error.message }));
  return body;
}

// The pay step re-renders on every countdown tick (every second) because
// flow.js emits 'state' on each tick. Tearing down and recreating the whole
// subtree that often risks dropping an in-flight click on "Pay now" (or, for
// a real payments adapter, unmounting its live #payment-element). Once
// mounted for a given expired/adapter state, later ticks only patch the
// countdown text, amount-due text, and pay button label/disabled state in
// place instead of rebuilding.
let payMount = null;
function renderPayStep(s, steps) {
  const sameShape = payMount && payMount.expired === !!s.expired && payMount.adapter === clientConfig.payments_adapter;
  if (!sameShape) {
    const node = el('div', { class: 'flow-step is-open' }, el('div', { class: 'flow-step__body' }, ...payView(s)));
    steps.replaceChildren(rail(s), node);
    payMount = {
      expired: !!s.expired,
      adapter: clientConfig.payments_adapter,
      countdownEl: node.querySelector('.countdown'),
      amountEl: node.querySelector('.amount-due'),
      payBtn: node.querySelector('.pay-btn'),
      errorEl: node.querySelector('.pay-error'),
    };
    return;
  }
  if (payMount.countdownEl && s.countdown.text) {
    payMount.countdownEl.textContent = `Your slot is held for ${s.countdown.text}.`;
    payMount.countdownEl.className = 'countdown' + (s.countdown.calm ? '' : ' is-urgent');
  }
  if (payMount.amountEl) {
    payMount.amountEl.textContent = `Amount due now: ${money(s.payment?.amount_cents ?? s.quote?.charge_now_cents ?? s.quote?.total_cents ?? 0)}`;
  }
  if (payMount.payBtn) {
    payMount.payBtn.disabled = ui.paying;
    payMount.payBtn.textContent = ui.paying ? 'Conjuring…' : 'Pay now (demo)';
  }
  const wantError = s.error ? s.error.message : null;
  if (wantError !== (payMount.errorEl?.textContent ?? null)) {
    // Error appeared, disappeared or changed since the last mount: rebuild
    // (rare - not tick-driven) so it stays correct without hand-rolled diffing.
    payMount = null;
    renderPayStep(s, steps);
  }
}
async function demoPay() {
  ui.paying = true;
  render();
  try {
    const id = flow.getState().hold.booking.id;
    await client.request('POST', '/dev/simulate-payment', { body: { booking_id: id } });
    await flow.completePayment();
    revealOpenStep();
  } catch (err) {
    announce(err.message ?? 'Payment could not be completed');
  } finally {
    ui.paying = false;
    render();
  }
}

// ---- summary / cart ------------------------------------------------------
function cartView(s) {
  const pkg = pkgOf(s);
  const d = flow.derivedGuests();
  const who = pkg ? (isTicketed(pkg) ? (d.total ? `${d.total} player${d.total === 1 ? '' : 's'}` : 'Not set') : `${pkg.guests.min} player${pkg.guests.min === 1 ? '' : 's'}`) : 'Not set';
  const when = s.selection.local_date ? whenLabel(s.selection.local_date, s.selection.local_start) : 'Not set';
  const extras = s.selection.addons.map((a) => s.config?.addons?.find((x) => x.key === a.addon_key)?.name).filter(Boolean);
  const total = s.quote?.total_cents ?? 0;

  const dl = el('dl', { class: 'cart__rows' });
  const row = (label, value, empty) => dl.append(el('div', { class: `cart__row${empty ? ' cart__row--empty' : ''}` }, el('dt', { text: label }), el('dd', { text: value })));
  row('Site', ui.location?.name ?? 'Not set', !ui.location);
  row('What', pkg ? splitName(pkg.name).name : 'Not chosen', !pkg);
  row('When', when, when === 'Not set');
  row('Players', who, who === 'Not set');
  if (extras.length) row('Extras', extras.join(', '));

  const content = el('div', {},
    el('div', { class: 'cart__head' }, el('h3', { text: 'Your booking' }), el('span', { class: 'tag', text: 'Demo' })),
    dl,
    el('div', { class: 'cart__total' }, el('span', { text: 'Total' }), el('b', { text: money(total) })),
    el('p', { class: 'cart__note', text: s.quote?.tax_cents ? `Includes GST of ${money(s.quote.tax_cents)}. Full payment taken now (fake).` : 'Prices GST-inclusive. Full payment taken now (fake).' }),
    s.quote_error ? el('div', { class: 'notice', style: 'margin:0 18px 16px', text: s.quote_error.message }) : null);

  const bar = el('button', { class: 'cart__bar', type: 'button', 'aria-expanded': 'false', onclick: (e) => {
    const open = $('#summary').classList.toggle('expanded');
    e.currentTarget.setAttribute('aria-expanded', open ? 'true' : 'false');
  } }, el('span', { text: 'Your booking' }), el('b', { text: money(total) }));

  return [el('div', { class: 'cart' }, bar, content)];
}

// ---- confirmed -----------------------------------------------------------
function confirmedView(s) {
  const b = s.booking;
  const dl = el('dl');
  const row = (k, v, cls) => { dl.append(el('dt', { text: k }), el('dd', { class: cls, text: v })); };
  const NS = 'http://www.w3.org/2000/svg';
  const tick = document.createElementNS(NS, 'svg');
  tick.setAttribute('viewBox', '0 0 48 48'); tick.setAttribute('fill', 'none'); tick.setAttribute('stroke', 'currentColor'); tick.setAttribute('stroke-width', '3'); tick.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS(NS, 'circle'); circle.setAttribute('cx', '24'); circle.setAttribute('cy', '24'); circle.setAttribute('r', '21');
  const path = document.createElementNS(NS, 'path'); path.setAttribute('d', 'M15 24l6 6 12-13'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
  tick.append(circle, path);

  const refBadge = el('div', { class: 'conf__refbadge' },
    el('p', { class: 'conf__refcap', text: 'Show this at the door' }),
    el('p', { class: 'conf__refbig', text: b.ref }));
  row('Site', ui.location?.name ?? '');
  row('When', whenLabel(b.local_date, b.local_start));
  row('Players', String(b.guests.total));
  row('Paid', money(b.paid_cents));
  // A look at what they just booked — three real holes.
  const PEEK = [
    { src: '/assets/img/hole-cave.webp', cap: 'The cave hole' },
    { src: '/assets/img/ghoul-clown.webp', cap: 'The XXX course' },
    { src: '/assets/img/skulls-green.webp', cap: 'The catacombs' },
  ];
  const peek = el('div', { class: 'app-peek' },
    el('p', { class: 'app-peek__head', text: 'A look at what you’re in for' }),
    el('div', { class: 'app-peek__strip' }, PEEK.map((p) =>
      el('figure', {}, el('img', { src: p.src, alt: p.cap, loading: 'lazy' }), el('figcaption', { text: p.cap })))));
  return [el('div', { class: 'conf' },
    el('div', { class: 'conf__mark' }, tick),
    el('h2', { class: 'h-lg glow-green', text: "You're booked. Mwahaha." }),
    el('p', { class: 'lead', style: 'margin-inline:auto', text: `Quote ${b.ref} if you need us. A confirmation email is on its way (well — it would be, if this weren't a demo).` }),
    refBadge,
    dl,
    el('div', { style: 'display:flex;gap:12px;justify-content:center;flex-wrap:wrap' },
      el('a', { class: 'btn btn--primary', href: '/' }, 'Back to the site'),
      el('a', { class: 'btn btn--ghost', href: '/vouchers.html' }, 'Gift a fright')),
    peek)];
}

// ---- render --------------------------------------------------------------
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
function render() { withFocusKept(paintAll); }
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
  if (!s.ready) { steps.replaceChildren(rollingLine('Opening the gates…')); summary.replaceChildren(); return; }

  if (s.step === 'pay') {
    renderPayStep(s, steps);
    summary.replaceChildren(...cartView(s));
    return;
  }
  payMount = null; // leaving the pay step: next visit gets a fresh mount

  const defs = stepsFor(s);
  const openDef = defs.find((d) => d.id === ui.open) ?? defs[0];
  const n = defs.indexOf(openDef) + 1;
  const node = (() => {
    if (openDef.id === 'location') return stepLocation(s, openDef, n);
    if (openDef.id === 'experience') return stepExperience(s, openDef, n);
    if (openDef.id === 'when') return stepWhen(s, openDef, n);
    if (openDef.id === 'players') return stepPlayers(s, openDef, n);
    if (openDef.id === 'extras') return stepExtras(s, openDef, n);
    return stepDetails(s, openDef, n);
  })();
  steps.replaceChildren(rail(s), node);
  summary.replaceChildren(...cartView(s));
}

// ---- boot ----------------------------------------------------------------
async function boot() {
  client = createClient({ baseUrl: '' });
  try { clientConfig = await client.getClientConfig(); } catch { /* demo defaults are fine */ }

  flow = createBookingFlow({ client, storage: window.localStorage, auth: { signIn } });
  flow.on('state', render);
  flow.on('announce', announce);
  flow.on('expired', () => announce('Your hold has expired. Nothing was charged.'));

  await flow.init();

  const s = flow.getState();
  const params = new URLSearchParams(location.search);
  // Resume: derive the site from the restored package.
  if (s.selection.package_key) ui.location = locationOf(s.selection.package_key);
  // Deep links: /app/?location=brewtown or /app/?package=bt_classic
  const wantLoc = params.get('location');
  if (!ui.location && wantLoc) ui.location = LOCATIONS.find((l) => l.id === wantLoc) ?? null;
  const wantPkg = params.get('package');
  if (wantPkg && s.packages.some((p) => p.key === wantPkg)) {
    ui.location = locationOf(wantPkg);
    await flow.selectPackage(wantPkg, { advance: false });
    ui.done.add('location'); ui.done.add('experience');
    ui.open = 'when';
    flow.refreshQuote();
  } else if (ui.location) {
    ui.done.add('location');
    ui.open = pkgOf(flow.getState()) ? 'when' : 'experience';
  }
  render();
}

// Dev sign-in locally; Firebase in production (the venue chooses).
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
