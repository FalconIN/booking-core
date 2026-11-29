// Shared admin dashboard. One build for every venue: its name, logo, primary
// colour, packages, capacity and whether it does food all come from
// /api/v1/admin/config, which reads venue.json. Nothing here knows any venue.
//
// No build step and no inline script (CSP). Every node is created and every
// value set as text or an attribute, so customer-supplied text can never
// become markup. Auth: a bearer token in sessionStorage; production sign-in
// (Firebase) plugs in by setting window.ADMIN_GET_TOKEN before this loads.
//
// The wire format is snake_case (docs/API.md) and this file speaks it verbatim,
// exactly as core/web/client.js does, so a field has one spelling everywhere.

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $brand = document.getElementById('brand');
const $topbar = document.getElementById('topbar');
const $foot = document.getElementById('foot');
const $panelRoot = document.getElementById('panel-root');
const $live = document.getElementById('live');

let CONFIG = null; // from /admin/config, loaded once at boot
let ME = null;     // from /admin/me: who is signed in, from verified claims only
let ready = null;  // the boot fetch; routing waits on it (see route())

// The venue's name, carried on brand.css (served from its config) so the
// sign-in screen — which runs before any authenticated fetch — can show it.
const VENUE_NAME = (() => {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--venue-name').trim();
    return raw ? JSON.parse(raw) : '';
  } catch { return ''; }
})();
if (VENUE_NAME) document.title = `${VENUE_NAME} admin`;

/* ---- tiny DOM builder --------------------------------------------------- */
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  append(n, kids);
  return n;
}
function append(parent, kids) {
  for (const kid of kids) {
    if (kid === null || kid === undefined || kid === false) continue;
    if (Array.isArray(kid)) append(parent, kid);
    else parent.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
}

const NS = 'http://www.w3.org/2000/svg';
// Icons are shape data, never markup strings.
const ICONS = {
  overview: ['M3 12h6V3H3zM13 21h8v-9h-8zM13 3v6h8V3zM3 21h6v-6H3z'],
  calendar: ['M4 6h16v15H4z', 'M4 10h16', 'M9 3v4M15 3v4'],
  bookings: ['M5 4h14v17l-7-4-7 4z'],
  customers: ['M4 20c0-3.3 3.6-5 8-5s8 1.7 8 5', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  blocks: ['M5 5h14v14H5z', 'M5 19 19 5'],
  reports: ['M5 20V9M12 20V4M19 20v-7'],
  audit: ['M4 5h16M4 12h16M4 19h10'],
};
function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] ?? []) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

/* ---- formatting --------------------------------------------------------- */
const money = (c) => `$${((c ?? 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hhmm = (t) => String(t ?? '').slice(0, 5);
const minsOf = (t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); };
const announce = (t) => { $live.textContent = t; };

// "Today" in the venue's timezone, not the browser's — staff in another
// timezone must still see the venue's day.
function venueToday() {
  const tz = CONFIG?.venue?.timezone;
  if (!tz) return iso(new Date());
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
// A UTC instant as { date, minutes } in the venue's timezone.
function venueLocal(utcISO) {
  const tz = CONFIG?.venue?.timezone;
  const d = new Date(utcISO);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t).value;
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: hour * 60 + Number(get('minute')) };
}
// One way of writing a date, everywhere: "Mon 9 Nov". Never the ISO form —
// 2026-11-09 is a storage format, not something to read off a screen during a
// phone call. The local_date and local_start a booking carries are ALREADY in
// the venue's own wall-clock terms, so this only has to format them; what it
// must not do is hand the string to `new Date()` and let the browser's own
// timezone shift the day, which is why parseISO builds the date from parts.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const dayLabel = (s, { long = false, year = false } = {}) => {
  if (!s) return '';
  const [y, m, d] = String(s).split('-').map(Number);
  const names = long ? WEEKDAYS_LONG : WEEKDAYS;
  return `${names[parseISO(s).getDay()]} ${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
};
// An instant (an audit row, a payment) in the VENUE's day and clock, so the
// times on screen all mean the same thing whoever is reading them.
function stampLabel(iso) {
  try {
    const { date, minutes } = venueLocal(iso);
    return `${dayLabel(date)}, ${timeLabel(minutes)}`;
  } catch { return String(iso ?? ''); }
}

// A date and a time together, as staff would say them: "Mon 9 Nov, 12:30".
const whenLabel = (date, start) => (start ? `${dayLabel(date)}, ${hhmm(start)}` : dayLabel(date));
// Column headings read "Mon 19" rather than whatever order the locale puts a
// bare weekday+day in.
const dayHeadLabel = (s, long = false) => {
  const d = parseISO(s);
  return `${d.toLocaleDateString(undefined, { weekday: long ? 'long' : 'short' })} ${d.getDate()}`;
};
const timeLabel = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

// How a booking should read at a glance: paid, part-paid, or still owing.
function bookingTone(b) {
  if (b.state === 'cancelled' || b.state === 'expired') return 'cancelled';
  if (b.state === 'no_show') return 'no_show';
  if (b.balance_owing_cents > 0 && b.paid_cents > 0) return 'owing';
  if (b.payment_status === 'paid') return 'paid';
  if (b.state === 'confirmed') return 'confirmed';
  return 'held';
}
const toneLabel = { held: 'Held', confirmed: 'Confirmed', paid: 'Paid', owing: 'Balance owing', cancelled: 'Cancelled', no_show: 'No show', completed: 'Completed' };
const pill = (tone, text) => el('span', { class: `pill pill--${tone}`, text: text ?? toneLabel[tone] ?? tone });

/* ---- api ---------------------------------------------------------------- */
const getToken = () => (window.ADMIN_GET_TOKEN ? window.ADMIN_GET_TOKEN() : sessionStorage.getItem('adminToken'));

// The venue's own public endpoints (availability, quote). The admin uses the
// same ones the website does rather than a second implementation of the same
// rules, so a slot the form offers is a slot a customer could have booked.
async function publicApi(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  return data;
}

async function api(path, { method = 'GET', body, raw } = {}) {
  const res = await fetch(`/api/v1/admin${path}`, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw && res.ok) return res;
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  return data;
}

/* ---- shared pieces ------------------------------------------------------ */
const hashQuery = () => new URLSearchParams(location.hash.split('?')[1] ?? '');
// replaceChildren renders a null argument as the text "null", so anything
// conditional is filtered out before it reaches the DOM.
const setKids = (node, kids) => node.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
const show = (...nodes) => setKids($app, nodes);
const fail = (e) => el('p', { class: 'err', role: 'alert', text: e.message });
const field = (label, input) => el('label', {}, label, input);
const panelbox = (...kids) => el('div', { class: 'panelbox' }, kids);
const empty = (text) => el('p', { class: 'empty', text });
const download = (blob, name) => el('a', { href: URL.createObjectURL(blob), download: name }).click();

function skeleton() {
  return el('div', {}, el('div', { class: 'skel skel--block' }), [0, 1, 2, 3, 4, 5].map(() => el('div', { class: 'skel skel--line' })));
}

// A section heading with a rule running off it: it marks where a new run of
// entries begins, rather than labelling a box.
const head = (title, aside) => el('div', { class: 'head' }, el('h2', { text: title }), aside ? el('span', { class: 'dim', text: aside }) : null);

// One figure of the day. The lead figure is set larger because the day's
// booking count is what staff look at first.
// An entry in the day book: when, what, and where it stands. Rows that are not
// about a time (a package, say) leave `when` out and lose the column with it,
// rather than holding an empty gutter open.
const entryRow = ({ when, what, sub, end, onclick, href }) =>
  el(onclick ? 'button' : 'div', { class: `row${when ? '' : ' row--untimed'}`, type: onclick ? 'button' : null, onclick },
    when ? el('span', { class: 'row__when', text: when }) : null,
    el('span', { class: 'row__what' }, el('b', { text: what }), sub ? el('span', { class: 'row__sub', text: sub }) : null),
    el('span', { class: 'row__end' }, end));

function table(columns, rows, { onSort, sort, dir, emptyText = 'Nothing to show.' } = {}) {
  if (!rows?.length) return el('div', { class: 'tablewrap' }, empty(emptyText));
  return el('div', { class: 'tablewrap' }, el('table', {},
    el('thead', {}, el('tr', {}, columns.map((c) => el('th', {
      scope: 'col',
      class: c.num ? 'num' : null,
      'data-sortable': c.sort && onSort ? true : null,
      onclick: c.sort && onSort ? () => onSort(c.sort) : null,
    }, c.label, c.sort && c.sort === sort ? (dir === 'asc' ? ' ↑' : ' ↓') : '')))),
    el('tbody', {}, rows.map((r) => el('tr', {}, columns.map((c) => el('td', { class: c.num ? 'num' : null }, c.render ? c.render(r) : r[c.key])))))));
}

// A figure that opens. <details> so it is keyboard-operable and announced
// correctly without any state handling of our own; whether it is open is
// remembered per device, because a front desk keeps the same ones open.
function figureBox({ key, value, label, note, detail }) {
  let open = false;
  try { open = localStorage.getItem(`adminFig.${key}`) === '1'; } catch { /* private mode */ }
  const chev = document.createElementNS(NS, 'svg');
  chev.setAttribute('viewBox', '0 0 24 24');
  chev.setAttribute('fill', 'none');
  chev.setAttribute('stroke', 'currentColor');
  chev.setAttribute('stroke-width', '2.4');
  chev.setAttribute('stroke-linecap', 'round');
  chev.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M5 9l7 7 7-7');
  chev.append(path);

  const box = el('details', { class: 'fig', open: open || null },
    el('summary', {},
      el('span', {},
        el('b', { class: 'fig__num', text: value }),
        el('span', { class: 'fig__label', text: label }),
        note ? el('span', { class: 'fig__note', text: note }) : null),
      el('span', { class: 'fig__chev' }, chev)),
    el('div', { class: 'fig__body' }, detail));
  box.addEventListener('toggle', () => {
    try { localStorage.setItem(`adminFig.${key}`, box.open ? '1' : '0'); } catch { /* private mode */ }
  });
  return box;
}

// How full, as a bar. Reading a week of numbers is slower than seeing it.
// `of` is a capacity by default, so a full bar is coloured as full. Pass
// `{ relative: true }` when the denominator is just the biggest value in the
// set being compared — the busiest day of a week is not a day at capacity, and
// colouring it red said it was.
const bar = (value, of, { relative = false } = {}) => {
  const pct = Math.min(100, Math.round((value / Math.max(1, of)) * 100));
  return el('span', {
    class: 'bar', role: 'img',
    'aria-label': relative ? `${value}` : `${value} of ${of}`,
  }, el('i', { class: !relative && pct >= 100 ? 'full' : null, style: `width:${pct}%` }));
};

// Two-step confirm plus a required reason. Not window.confirm: dialogs block
// automation and are dismissed by reflex on a touch screen.
// `preview` is shown BEFORE anything is pressed: for money, what will happen
// has to be readable while the staff member is still deciding, not revealed
// only once they have committed to the first press.
// An action and everything it needs, in its own titled card. The panel used to
// be eleven bare inputs in a row with placeholders standing in for labels; at a
// front desk that is slow to read and easy to get wrong.
function actionCard({ title, hint, danger, children }) {
  return el('section', { class: `acard${danger ? ' acard--danger' : ''}` },
    el('h4', { class: 'acard__title', text: title }),
    hint ? el('p', { class: 'acard__hint', text: hint }) : null,
    ...children.filter(Boolean));
}

// Cash / EFTPOS / Bank as buttons. Typing "eftpos" into a free-text box with
// the hint `cash | eftpos | bank_transfer` is a typo waiting to happen, and on
// a tablet it means opening a keyboard to say one of three things.
const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'eftpos', label: 'EFTPOS' },
  { value: 'bank_transfer', label: 'Bank' },
];
function methodPicker(name = 'method', initial = 'eftpos') {
  const hidden = el('input', { type: 'hidden', name, value: initial });
  const group = el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Payment method' });
  const paint = () => setKids(group, PAYMENT_METHODS.map((m) => el('button', {
    type: 'button',
    class: `seg${hidden.value === m.value ? ' is-on' : ''}`,
    role: 'radio',
    'aria-checked': String(hidden.value === m.value),
    text: m.label,
    onclick: () => { hidden.value = m.value; paint(); },
  })));
  paint();
  return el('div', {}, hidden, group);
}

// Money and dates get a preview before anything happens: what it will do, to
// what, for how much — then Confirm. The old armed-button pattern was a second
// click, not a preview, so staff confirmed without ever being shown a number.
function stagedAction({ label, danger, describe, fields = [], run, onDone }) {
  const msg = el('div');
  const stage = el('div');
  const body = el('div', { class: 'stack' }, ...fields.map((f) => f.node));
  const read = () => Object.fromEntries(fields.map((f) => [f.name, f.read()]));

  const reset = () => {
    setKids(msg, []);
    setKids(stage, [el('button', {
      class: danger ? 'danger sm' : 'sm',
      type: 'button',
      text: label,
      onclick: () => {
        let described;
        try { described = describe(read()); }
        catch (err) { setKids(msg, [fail(err)]); return; }
        setKids(stage, [el('div', { class: 'confirmbox' },
          el('p', { class: 'confirmbox__what' }, ...described),
          el('div', { class: 'actions' },
            el('button', {
              class: danger ? 'danger sm' : 'primary sm', type: 'button', text: 'Confirm',
              onclick: async (e) => {
                e.target.disabled = true;
                try { await run(read()); onDone?.(); }
                catch (err) { setKids(msg, [fail(err)]); reset(); }
              },
            }),
            el('button', { class: 'ghost sm', type: 'button', text: 'Back', onclick: reset })))]);
      },
    })]);
  };
  reset();
  return el('div', {}, body, stage, msg);
}

// Every action that writes catches its own failure and says so in ONE place
// that is replaced each time, rather than throwing into the void (the plain
// buttons had no catch at all, so a failure was a silent unhandled rejection)
// or appending another error line under the last one.
function safely(fn, into) {
  return async (e) => {
    const btn = e?.currentTarget;
    if (btn) btn.disabled = true;
    setKids(into, []);
    try { await fn(); }
    catch (err) { setKids(into, [fail(err)]); }
    finally { if (btn) btn.disabled = false; }
  };
}

// Moving a booking: a date, then the times actually free on it. Typing
// YYYY-MM-DD and HH:MM blind was the slowest thing on the panel and gave no
// warning about a clash until after it had been submitted.
function moveControl(b, post) {
  const date = el('input', { type: 'date', value: b.local_date });
  const reason = el('input', { required: true });
  const chosen = { start: null };
  const slots = el('div', { class: 'slotpick' });
  const msg = el('div');

  const load = async () => {
    setKids(slots, [el('p', { class: 'dim', text: 'Looking up free times…' })]);
    try {
      const d = await publicApi(`/availability?package_key=${encodeURIComponent(b.package_key)}&date=${date.value}&guests=${b.guests_total}`);
      const free = d.slots ?? [];
      if (!free.length) { setKids(slots, [el('p', { class: 'empty', text: 'Nothing free that day.' })]); return; }
      const paint = () => setKids(slots, free.map((s) => el('button', {
        type: 'button', class: `slot${s.local_start === chosen.start ? ' is-on' : ''}`,
        'aria-pressed': String(s.local_start === chosen.start),
        text: hhmm(s.local_start),
        onclick: () => { chosen.start = s.local_start; paint(); },
      })));
      paint();
    } catch (err) { setKids(slots, [fail(err)]); }
  };
  date.addEventListener('change', () => { chosen.start = null; load(); });
  load();

  return el('div', {}, msg,
    stagedAction({
      label: 'Move booking',
      fields: [
        { name: 'date', node: field('New date', date), read: () => date.value },
        { name: 'start', node: el('div', {}, el('span', { class: 'fieldlabel', text: 'Free times' }), slots), read: () => chosen.start },
        { name: 'reason', node: field('Reason', reason), read: () => reason.value.trim() },
      ],
      describe: (f) => {
        if (!f.start) throw new Error('Pick one of the free times.');
        if (!f.reason) throw new Error('Give a reason — it goes on the audit trail.');
        return [`Move ${b.ref} to `, el('b', { text: whenLabel(f.date, f.start) }),
          '. If the price changes, the difference is charged or refunded.'];
      },
      run: (f) => post('move', { reason: f.reason, changes: { local_date: f.date, local_start: f.start } }),
    }));
}

// What cancelling actually does to the money, itemised. The old one-liner read
// as a contradiction — "the policy refunds 100% at this notice, so $0.00 goes
// back" — because it stated the percentage without saying what it applied to.
function cancelBreakdown(b, preview, owing) {
  if (!preview) {
    return el('p', { class: 'dim', text: 'This booking cannot be cancelled from its current state.' });
  }
  const paid = Number(b.paid_cents ?? 0);
  const kept = Number(preview.non_refundable_deposit_cents ?? 0);
  const refund = Number(preview.refund_cents ?? 0);
  const rows = [
    ['Paid so far', money(paid)],
    kept ? ['Non-refundable deposit the venue keeps', `− ${money(kept)}`] : null,
    ['Refundable at this notice', `${preview.percent}% of ${money(Math.max(0, paid - kept))}`],
    ['Refund', money(refund)],
    owing > 0 ? ['Still owing (not collected)', money(owing)] : null,
  ].filter(Boolean);

  const dl = el('dl', { class: 'kv kv--breakdown' });
  for (const [k, v] of rows) dl.append(el('dt', { text: k }), el('dd', { text: v }));
  return el('div', {},
    el('p', { class: 'dim', text: `Cancelling ${Math.round(preview.hours_before_start)} hours before the booking starts.` }),
    dl);
}

function actionForm({ label, danger, needsReason = true, fields = [], preview, run }) {
  const msg = el('span');
  const reason = needsReason ? el('input', { name: 'reason', required: true, placeholder: 'Reason' }) : null;
  const extras = fields.map((f) => el('input', { name: f.name, placeholder: f.placeholder, type: f.type ?? 'text', required: f.required ?? false, step: f.type === 'number' ? '0.01' : null }));
  const btn = el('button', { class: danger ? 'danger' : '', type: 'submit', text: label });
  const form = el('form', { class: 'filters', onsubmit: async (e) => {
    e.preventDefault();
    if (!form.dataset.armed) {
      form.dataset.armed = '1';
      btn.textContent = `Confirm: ${label}`;
      return;
    }
    try { msg.textContent = ''; await run(Object.fromEntries(new FormData(form))); }
    catch (err) { msg.className = 'err'; msg.textContent = err.message; form.dataset.armed = ''; btn.textContent = label; }
  } }, reason, extras, btn, msg);
  return preview ? el('div', {}, el('p', { class: 'dim', style: 'margin:0 0 6px', text: preview }), form) : form;
}

/* ---- side panel --------------------------------------------------------- */
let closePanel = () => {};
function openPanel(build) {
  closePanel();
  const backdrop = el('div', { class: 'panel-backdrop', onclick: () => closePanel() });
  const panel = el('aside', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Booking details' });
  $panelRoot.replaceChildren(backdrop, panel);
  const onKey = (e) => { if (e.key === 'Escape') closePanel(); };
  addEventListener('keydown', onKey);
  closePanel = () => { $panelRoot.replaceChildren(); removeEventListener('keydown', onKey); closePanel = () => {}; };
  setKids(panel, [el('div', {}, el('div', { class: 'skel skel--line' }), el('div', { class: 'skel skel--line' }))]);
  build(panel, closePanel);
  return panel;
}

async function openBookingPanel(id) {
  const panel = openPanel(() => {});
  try {
    const d = await api(`/bookings/${id}`);
    setKids(panel, bookingDetail(d, { compact: true }));
  } catch (err) {
    setKids(panel, [fail(err)]);
  }
}

/* ---- booking detail (shared by the panel and the full page) ------------- */
function bookingDetail(d, { compact = false } = {}) {
  const b = d.booking;
  const tone = bookingTone({ ...b, balance_owing_cents: Math.max(0, b.total_cents - b.paid_cents) });
  const owing = Math.max(0, b.total_cents - b.paid_cents);
  const snap = b.pricing_snapshot ?? {};
  const reload = () => (compact ? openBookingPanel(b.id) : route());
  const post = (path, body) => api(`/bookings/${b.id}/${path}`, { method: 'POST', body }).then(reload);
  // One replaceable line for the quick desk actions, so failures are visible
  // and never stack up under each other.
  const actionMsg = el('div');

  const rows = [
    ['Ref', b.ref], ['Package', packageName(b.package_key)],
    isMultiResource() ? ['Resource', packageResources(b.package_key)] : null,
    ['When', `${whenLabel(b.local_date, b.local_start)} · ${b.duration_min} minutes`],
    ['Guests', `${b.guests_total} (${b.guests_children} children)`],
    ['Customer', b.customer_name], ['Phone', b.customer_phone], ['Email', b.customer_email],
    ['Total', money(b.total_cents), placeholderTag(b.package_key)],
    ['Paid', money(b.paid_cents)],
    owing > 0 ? ['Balance owing', money(owing)] : null,
    b.refunded_cents ? ['Refunded', money(b.refunded_cents)] : null,
    ['Source', b.source === 'web' ? 'Booked online' : b.source === 'admin' ? 'Taken at the desk' : 'Imported'],
    ['Notes', b.notes], ['Dietary', b.dietary_notes],
  ].filter((r) => r && r[1] !== null && r[1] !== undefined && r[1] !== '');

  const dl = el('dl', { class: 'kv' });
  for (const [k, v, extra] of rows) dl.append(el('dt', { text: k }), el('dd', {}, String(v), extra ?? null));

  // Ticket lines read off the frozen snapshot, so they say what was actually sold.
  const ticketLines = (snap.lines ?? []).filter((l) => l.kind === 'ticket');
  const addonLines = (snap.lines ?? []).filter((l) => l.kind === 'addon');

  const noteForm = el('form', { class: 'filters', onsubmit: async (e) => {
    e.preventDefault();
    try { await post('note', { note: e.target.note.value }); } catch (err) { e.target.append(fail(err)); }
  } }, el('input', { name: 'note', required: true, placeholder: 'Add a note' }), el('button', { class: 'sm', text: 'Add' }));

  const head = el('div', { class: 'panel__head' },
    el('div', {}, el('h2', { text: `Booking ${b.ref}` }), el('div', { class: 'dim', text: whenLabel(b.local_date, b.local_start) })),
    el('div', { class: 'topbar__spacer' }),
    pill(tone),
    compact ? el('button', { class: 'ghost sm', text: '×', 'aria-label': 'Close', onclick: () => closePanel() }) : null);

  return [
    head,
    compact ? el('p', {}, el('a', { href: `#/booking/${b.id}`, text: 'Open full page', onclick: () => closePanel() })) : el('p', {}, el('a', { href: '#/bookings', text: 'Back to bookings' })),
    dl,
    ticketLines.length ? el('div', {}, el('h3', { text: 'Tickets' }), table([
      // `variant_key` is the wire spelling: the router snake_cases every
      // response, so a camelCase read here silently found nothing and the
      // bundle's composition label never appeared.
      { label: 'Ticket', render: (l) => {
        const name = ticketName(b.package_key, l.key);
        const parts = l.composition_index === undefined
          ? null
          : bundleComposition(b.package_key, l.key, l.composition_index, l.variant_key);
        return parts ? `${name}: ${parts}` : name;
      } },
      { label: 'Qty', key: 'quantity', num: true },
      { label: 'Each', render: (l) => money(l.unit_price_cents), num: true },
      { label: 'Total', render: (l) => money(l.line_total_cents), num: true },
    ], ticketLines)) : null,
    addonLines.length || d.items?.length ? el('div', {}, el('h3', { text: 'Add-ons' }), table([
      { label: 'Add-on', render: (r) => addonName(r.addon_key) },
      { label: 'Variant', render: (r) => variantName(r.addon_key, r.variant_key) },
      { label: 'Qty', key: 'quantity', num: true },
    ], d.items ?? [], { emptyText: 'No add-ons.' })) : null,
    el('h3', { text: 'Payments' }),
    table([{ label: 'Kind', key: 'kind' }, { label: 'Provider', key: 'provider' }, { label: 'Status', key: 'status' }, { label: 'Amount', render: (r) => money(r.amount_cents), num: true }], d.payments, { emptyText: 'Nothing taken yet.' }),
    d.refunds?.length ? el('div', {}, el('h3', { text: 'Refunds' }), table([{ label: 'Status', key: 'status' }, { label: 'Amount', render: (r) => money(r.amount_cents), num: true }, { label: 'Reason', key: 'reason' }], d.refunds)) : null,
    el('h3', { text: 'Notes' }), noteForm,
    el('h3', { text: 'Actions' }),

    actionCard({ title: 'At the desk', children: [
      el('div', { class: 'actions' },
        el('button', { class: 'sm', text: 'Resend confirmation', onclick: safely(() => post('resend-confirmation'), actionMsg) }),
        b.state === 'held' ? el('button', { class: 'sm', text: 'Confirm without payment', onclick: safely(() => post('confirm'), actionMsg) }) : null,
        b.state === 'confirmed' && !b.arrived_at ? el('button', { class: 'sm', text: 'Mark arrived', onclick: safely(() => post('arrived'), actionMsg) }) : null,
        el('button', { class: 'sm', text: 'Mark complete', onclick: safely(() => post('complete'), actionMsg) }),
        el('button', { class: 'sm', text: 'Mark no-show', onclick: safely(() => post('no-show'), actionMsg) })),
      actionMsg,
    ] }),

    actionCard({
      title: 'Take payment',
      hint: owing > 0 ? `${money(owing)} still owing on this booking.` : 'This booking is paid up.',
      children: [(() => {
        const method = methodPicker();
        const amount = el('input', { type: 'number', step: '0.01', min: '0', value: owing > 0 ? (owing / 100).toFixed(2) : '' });
        return stagedAction({
          label: 'Record payment',
          fields: [
            { name: 'amount', node: field('Amount ($)', amount), read: () => Math.round(Number(amount.value) * 100) },
            { name: 'method', node: field('Method', method), read: () => method.querySelector('input').value },
          ],
          describe: (f) => {
            if (!Number.isInteger(f.amount) || f.amount <= 0) throw new Error('Enter an amount.');
            const label = PAYMENT_METHODS.find((m) => m.value === f.method)?.label ?? f.method;
            const after = Math.max(0, owing - f.amount);
            return [`Record ${money(f.amount)} taken by ${label}. `,
              el('b', { text: after === 0 ? 'That settles the booking.' : `${money(after)} will still be owing.` })];
          },
          run: (f) => post('manual-payment', { amount_cents: f.amount, method: f.method }),
        });
      })()],
    }),

    actionCard({
      title: 'Move',
      hint: 'Pick a day and one of its free times. Moving may change the price.',
      children: [moveControl(b, post)],
    }),

    actionCard({
      title: 'Cancel and refund',
      danger: true,
      children: [
        cancelBreakdown(b, d.cancel_preview, owing),
        (() => {
          const reason = el('input', { required: true });
          const override = el('input', { type: 'number', step: '0.01', min: '0' });
          return stagedAction({
            label: 'Cancel booking', danger: true,
            fields: [
              { name: 'reason', node: field('Reason', reason), read: () => reason.value.trim() },
              { name: 'override', node: field('Refund a different amount ($, optional)', override), read: () => (override.value === '' ? null : Math.round(Number(override.value) * 100)) },
            ],
            describe: (f) => {
              if (!f.reason) throw new Error('Give a reason — it goes on the audit trail.');
              const amount = f.override ?? d.cancel_preview?.refund_cents ?? 0;
              return [`Cancel ${b.ref} and refund `, el('b', { text: money(amount) }),
                f.override != null ? ' (overriding the policy).' : ' as the policy allows.'];
            },
            run: (f) => post('cancel', { reason: f.reason, ...(f.override != null ? { override_amount_cents: f.override } : {}) }),
          });
        })(),
        (() => {
          const reason = el('input', { required: true });
          const amount = el('input', { type: 'number', step: '0.01', min: '0', required: true });
          const refundable = Math.max(0, b.paid_cents - b.refunded_cents);
          return stagedAction({
            label: 'Refund without cancelling', danger: true,
            fields: [
              { name: 'amount', node: field('Amount ($)', amount), read: () => Math.round(Number(amount.value) * 100) },
              { name: 'reason', node: field('Reason', reason), read: () => reason.value.trim() },
            ],
            describe: (f) => {
              if (!f.reason) throw new Error('Give a reason — it goes on the audit trail.');
              if (!Number.isInteger(f.amount) || f.amount <= 0) throw new Error('Enter an amount.');
              if (f.amount > refundable) throw new Error(`Only ${money(refundable)} can still be refunded.`);
              return [`Refund `, el('b', { text: money(f.amount) }), ` and leave the booking as it is.`];
            },
            run: (f) => post('refund', { reason: f.reason, amount_cents: f.amount }),
          });
        })(),
      ],
    }),
    el('h3', { text: 'Audit timeline' }),
    table([
      { label: 'When', render: (r) => stampLabel(r.at) },
      { label: 'Who', render: (r) => actorLabel(r) },
      { label: 'Action', render: (r) => auditLabel(r.action) },
    ], d.audit_timeline, { emptyText: 'No history yet.' }),
  ];
}

// A wall-clock time at the VENUE, as a UTC instant. `new Date('2026-10-27T14:00')`
// resolves in the browser's zone, so a closure drawn from a laptop in Sydney
// landed two hours out at a Wellington venue — silent whenever the two zones
// happen to match, which is why it survived local testing. Hard rule 3 keeps
// date arithmetic in one place on the server; this is the browser's minimum
// equivalent, and it is the only place the admin converts a local time.
function venueLocalToUTC(localDateTime) {
  const tz = CONFIG?.venue?.timezone;
  if (!tz) return new Date(localDateTime).toISOString();
  const offsetAt = (date) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hour12: false,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(date).map((p) => [p.type, p.value]));
    const asIfUTC = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
    return asIfUTC - date.getTime();
  };
  // Read the wall time as if it were UTC, then subtract the zone's offset at
  // that instant. A second pass settles the hour either side of a DST change,
  // where the offset at the guess differs from the offset at the answer.
  // Read the wall time as if it were UTC, then subtract the zone's offset at
  // that instant; a second pass settles the hour either side of a DST change,
  // where the offset at the guess differs from the offset at the answer.
  //
  // Checked against luxon (the server's own library) every half hour across
  // both DST weekends in Pacific/Auckland, Europe/London and America/New_York:
  // 1726 of 1728 agree. The two that differ are the repeated hour at the end
  // of NZ daylight saving, where the wall time genuinely happens twice and
  // this picks the second occurrence while luxon picks the first. A venue
  // closure spanning that hour is an hour longer than intended, once a year.
  const guess = new Date(`${localDateTime}:00Z`);
  const first = guess.getTime() - offsetAt(guess);
  return new Date(guess.getTime() - offsetAt(new Date(first))).toISOString();
}

/* ---- Names, not keys ----------------------------------------------------
   Everything the venue named in its config is shown by that name. A raw key
   like `whole_venue_hire` or `manual_payment_recorded` on screen reads as an
   unfinished prototype, and in front of an owner it reads as someone else's
   data. Each of these falls back to the key rather than to nothing, so a
   config that has moved on still renders something truthful. */
const findPackage = (key) => CONFIG?.packages?.find((p) => p.key === key) ?? null;
const packageName = (key) => findPackage(key)?.name ?? key;

// A booking occupies the resource(s) its package consumes. A venue with more
// than one bookable resource is effectively multi-location, so the bookings
// list and detail show which one; a single-resource venue never does, and its
// admin is unchanged. Generic — the label is whatever the venue named the
// resource (core holds no venue specifics).
const isMultiResource = () => (CONFIG?.resources?.length ?? 0) > 1;
const resourceName = (key) => CONFIG?.resources?.find((r) => r.key === key)?.name ?? key;
const packageResources = (key) => (findPackage(key)?.resource_keys ?? []).map(resourceName).join(', ') || '—';

const addonName = (key) => CONFIG?.addons?.find((a) => a.key === key)?.name ?? key;
const variantName = (addonKey, variantKey) =>
  CONFIG?.addons?.find((a) => a.key === addonKey)?.variants?.find((v) => v.key === variantKey)?.name ?? variantKey;

// A ticket line's key is a tier key or a bundle key, depending which was sold.
function ticketName(packageKey, lineKey) {
  const pkg = findPackage(packageKey);
  return pkg?.tiers?.find((t) => t.key === lineKey)?.name
    ?? pkg?.bundles?.find((b) => b.key === lineKey)?.name
    ?? lineKey;
}

// A tier as a plain noun inside a sentence: "Kid (under 16)" is the price-list
// name, but "2 kids" is how it should read in a composition.
function tierNoun(name, count) {
  const base = String(name ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
  return count === 1 ? base : `${base}s`;
}

// What a bundle line is made of — "2 adults + 2 kids" — rebuilt from the
// venue's current config using the composition index the line recorded.
// Deliberately NOT read off the snapshot's stored label: that text was frozen
// when the booking was made, so rebuilding it here means an old booking and a
// new one are described the same way. Falls back to the stored label when the
// composition no longer exists in the config.
function bundleComposition(packageKey, lineKey, compositionIndex, storedLabel) {
  const bundle = findPackage(packageKey)?.bundles?.find((b) => b.key === lineKey);
  const composition = bundle?.compositions?.[compositionIndex];
  if (!composition) return storedLabel ?? null;
  return Object.entries(composition)
    .map(([tierKey, n]) => `${n} ${tierNoun(ticketName(packageKey, tierKey), n)}`)
    .join(' + ');
}

// Audit actions are snake_case event names. Spell them out; anything not
// listed degrades to sentence case rather than showing the raw token.
const AUDIT_LABELS = {
  booking_created: 'Booking created',
  booking_confirmed: 'Booking confirmed',
  booking_confirmed_by_staff: 'Confirmed by staff, without payment',
  booking_marked_arrived: 'Marked arrived',
  booking_completed: 'Marked complete',
  booking_no_show: 'Marked a no-show',
  booking_cancelled: 'Booking cancelled',
  booking_edited: 'Booking edited',
  booking_moved: 'Booking moved',
  manual_payment_recorded: 'Manual payment recorded',
  refund_issued: 'Refund issued',
  note_added: 'Note added',
  block_created: 'Closure created',
  block_deleted: 'Closure removed',
  confirmation_resent: 'Confirmation resent',
  customer_anonymised: 'Customer anonymised',
  payment_corrected: 'Payment corrected',
};
const auditLabel = (action) =>
  AUDIT_LABELS[action] ?? String(action ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

// Who did it. A UUID tells the owner nothing, and the actor id is often a
// provider's subject claim, which should not be on screen at all.
function actorLabel(row) {
  const role = row?.actor_role;
  if (!row?.actor_id && !role) return 'System';
  if (role === 'customer') return 'Online';
  if (role === 'admin' || role === 'staff') return 'Staff';
  return 'System';
}

// What the money actually says, worked out from the cents rather than read
// off a stored flag that can go stale.
function paymentState(b) {
  const paid = Number(b.paid_cents ?? 0);
  const total = Number(b.total_cents ?? 0);
  const refunded = Number(b.refunded_cents ?? 0);
  if (refunded > 0 && refunded >= paid) return { tone: 'cancelled', label: 'Refunded' };
  if (refunded > 0) return { tone: 'owing', label: 'Part refunded' };
  if (paid === 0) return { tone: 'held', label: 'Unpaid' };
  if (paid >= total) return { tone: 'paid', label: 'Paid' };
  return { tone: 'owing', label: findPackage(b.package_key)?.takes_deposit ? 'Deposit paid' : 'Part paid' };
}

// A package whose figures the venue has not confirmed yet. Shown next to the
// money, never instead of it, so the flow still works end to end.
const isPlaceholderPriced = (packageKey) => findPackage(packageKey)?.price_placeholder === true;
const placeholderTag = (packageKey) =>
  isPlaceholderPriced(packageKey)
    ? el('span', { class: 'tag tag--placeholder', title: 'This price has not been confirmed by the venue yet', text: 'Placeholder' })
    : null;

/* ---- Greeting -----------------------------------------------------------
   Time of day is read in the VENUE's timezone, not the browser's: someone
   covering the desk from another country should still be told the venue's
   morning. */
function greeting() {
  const tz = CONFIG?.venue?.timezone;
  let hour = new Date().getHours();
  if (tz) {
    const h = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).formatToParts(new Date()).find((p) => p.type === 'hour')?.value;
    if (h !== undefined) hour = Number(h) % 24;
  }
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

// A first name to greet by, from verified token claims only. Falls back to the
// local part of the email, then to nothing at all rather than to "admin".
function myName() {
  const name = (ME?.name ?? '').trim();
  if (name) return name.split(/\s+/)[0];
  const local = (ME?.email ?? '').split('@')[0];
  if (!/^[a-z][a-z.'-]*$/i.test(local)) return '';
  const first = local.split('.')[0];
  return first[0].toUpperCase() + first.slice(1);
}

// One plain sentence about the shape of the day, so the greeting says
// something rather than just being warm.
function todayLine(d, cap) {
  if (!d.bookings_today) return 'Nothing booked today, but walk-ins are welcome.';
  const first = d.slots[0] && hhmm(d.slots[0].local_start);
  const last = d.slots[d.slots.length - 1] && hhmm(d.slots[d.slots.length - 1].local_start);
  const span = first && last && first !== last ? ` between ${first} and ${last}` : first ? ` at ${first}` : '';
  // Measured at the busiest moment, so "full" means the course is actually
  // full rather than that a lot of people passed through over the day.
  const full = cap && d.peak?.guests >= cap
    ? (d.peak.exclusive ? ` The venue is on private hire at ${hhmm(d.peak.at)}.` : ` Full at ${hhmm(d.peak.at)}.`)
    : '';
  return `${d.bookings_today} booking${d.bookings_today === 1 ? '' : 's'}${span}.${full}`;
}

// A block's `during` comes back as Postgres' own range text,
// ["2026-10-27 14:00:00+13","2026-10-27 17:00:00+13"). Staff should see times,
// not that.
function formatRange(during) {
  const m = /^\[?"?([^",]+)"?,"?([^")]+)"?\)?$/.exec(String(during ?? ''));
  if (!m) return String(during ?? '');
  // Postgres writes a whole-hour zone offset as "+13"; Date needs "+13:00".
  const toISO = (s) => s.trim().replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  let a;
  let b;
  try { a = venueLocal(toISO(m[1])); b = venueLocal(toISO(m[2])); }
  catch { return String(during ?? ''); }
  const span = a.date === b.date
    ? `${timeLabel(a.minutes)} – ${timeLabel(b.minutes)}`
    : `${timeLabel(a.minutes)} – ${dayLabel(b.date)} ${timeLabel(b.minutes)}`;
  return `${dayLabel(a.date)}, ${span}`;
}

/* ---- views -------------------------------------------------------------- */
const views = {
  async overview() {
    show(skeleton());
    const d = await api('/today');
    const cap = CONFIG.guest_capacity;
    const maxGuests = Math.max(1, ...d.upcoming_days.map((x) => x.guests));

    // Each figure opens onto the working behind it, so nothing is repeated
    // elsewhere on the page: the day's slots live under the booking count, the
    // money owed under the amount owed.
    const slotRows = (withBar) => (d.slots.length
      ? el('div', { class: 'rows' }, d.slots.map((s) => entryRow({
          when: hhmm(s.local_start),
          what: `${s.bookings} booking${s.bookings === 1 ? '' : 's'}`,
          sub: `${s.guests} guest${s.guests === 1 ? '' : 's'}${cap ? ` of ${cap}` : ''}`,
          end: withBar && cap ? bar(s.guests, cap) : null,
        })))
      : el('p', { class: 'empty', text: 'Nothing booked today.' }));

    show(
      el('div', { class: 'greet' },
        el('h1', { text: myName() ? `${greeting()}, ${myName()}` : greeting() }),
        el('p', { text: `${dayLabel(d.today, { long: true })}. ${todayLine(d, cap)}` })),

      el('div', { class: 'figures' },
        figureBox({
          key: 'bookings', value: String(d.bookings_today),
          label: d.bookings_today === 1 ? 'booking today' : 'bookings today',
          note: d.slots.length ? `across ${d.slots.length} time${d.slots.length === 1 ? '' : 's'}` : null,
          detail: slotRows(false),
        }),
        figureBox({
          key: 'guests', value: String(d.guests_expected), label: 'guests expected',
          // The denominator belongs to the busiest moment, not to the day:
          // "of 40 places" against a day's running total was comparing two
          // different things and turning ordinary days red.
          note: cap && d.peak?.at
            ? (d.peak.exclusive ? `private hire holds all ${cap} at ${hhmm(d.peak.at)}` : `peak ${d.peak.guests}/${cap} at ${hhmm(d.peak.at)}`)
            : cap ? `nothing on the course yet` : null,
          detail: slotRows(true),
        }),
        figureBox({
          key: 'taken', value: money(d.revenue_today), label: 'taken today',
          note: d.revenue_by_package.length ? `from ${d.revenue_by_package.length} package${d.revenue_by_package.length === 1 ? '' : 's'}` : null,
          detail: d.revenue_by_package.length
            ? el('div', { class: 'rows' }, d.revenue_by_package.map((r) => entryRow({
                when: '',
                what: packageName(r.package_key),
                sub: `${r.bookings} booking${r.bookings === 1 ? '' : 's'}`,
                end: money(r.paid_cents),
              })))
            : el('p', { class: 'empty', text: 'Nothing taken today yet.' }),
        }),
        figureBox({
          key: 'owed', value: money(d.balance_owing_cents), label: 'still owed',
          note: d.balances_due.length ? `across ${d.balances_due.length} booking${d.balances_due.length === 1 ? '' : 's'}` : 'nothing outstanding',
          detail: d.balances_due.length
            ? el('div', { class: 'rows' }, d.balances_due.slice(0, 10).map((r) => entryRow({
                when: dayHeadLabel(r.local_date),
                what: r.ref,
                sub: `${money(r.paid_cents)} of ${money(r.total_cents)} paid`,
                end: money(r.balance_owing_cents),
                onclick: () => openBookingPanel(r.id),
              })))
            : el('p', { class: 'empty', text: 'Every booking is paid up.' }),
        })),

      el('div', { class: 'split' },
        el('div', {},
          el('div', { class: 'stackblock' },
            head('The next seven days'),
            d.upcoming_days.length
              ? el('div', { class: 'rows' }, d.upcoming_days.map((u) => entryRow({
                  when: dayHeadLabel(u.local_date),
                  what: `${u.bookings} booking${u.bookings === 1 ? '' : 's'}`,
                  sub: `${u.guests} guest${u.guests === 1 ? '' : 's'}`,
                  end: bar(u.guests, maxGuests, { relative: true }),
                })))
              : el('p', { class: 'empty', text: 'Nothing booked in the week ahead.' })),

          CONFIG.has_food_addons ? await foodPrepBlock(d.today) : null),

        // The exception column. This one gets a box because it is a different
        // kind of thing: a list of what is wrong, not a record of the day.
        el('div', {},
          el('div', { class: 'panelbox' },
            head(d.needs_attention.length ? 'Needs you' : 'All clear'),
            d.needs_attention.length
              ? el('div', { class: 'rows' }, d.needs_attention.slice(0, 8).map((r) => entryRow({
                  when: dayHeadLabel(r.local_date),
                  what: r.ref,
                  sub: `${packageName(r.package_key)} · ${paymentState(r).label.toLowerCase()}`,
                  end: pill(bookingTone({ ...r, balance_owing_cents: 0 })),
                  onclick: () => openBookingPanel(r.id),
                })))
              : el('p', { class: 'dim', text: 'No unpaid holds and no failed payments.' }),
            d.needs_attention.length > 8 ? el('p', { class: 'dim', style: 'margin-top:10px' }, el('a', { href: '#/bookings?state=held', text: `See all ${d.needs_attention.length}` })) : null))),
    );
  },

  async calendar() {
    const q = hashQuery();
    // A seven-column week grid does not fit a front-desk tablet, so that is
    // where the day view starts. An explicit choice in the URL always wins.
    const narrow = typeof matchMedia === 'function' && matchMedia('(max-width: 1040px)').matches;
    const view = q.get('view') ?? (narrow ? 'day' : 'week');
    const date = q.get('date') ?? venueToday();
    show(skeleton());
    const range = calendarRange(view, date);
    const [data] = await Promise.all([api(`/calendar?from_date=${range.from}&to_date=${range.to}`)]);
    const pkg = q.get('package') ?? '';
    const state = q.get('state') ?? '';
    // Cancelled and expired bookings are struck-through noise that still take
    // up a lane each, squeezing the live ones into slivers. They are shown only
    // when someone filters for them deliberately.
    const bookings = data.bookings.filter((b) =>
      (!pkg || b.package_key === pkg)
      && (state ? b.state === state : b.state !== 'cancelled' && b.state !== 'expired'));
    const setQ = (k, v) => { if (v) q.set(k, v); else q.delete(k); location.hash = `#/calendar?${q}`; };
    const go = (d) => setQ('date', d);

    const head = el('div', { class: 'cal__head' },
      el('div', { class: 'seg' }, ['month', 'week', 'day'].map((v) =>
        el('button', { text: v[0].toUpperCase() + v.slice(1), 'aria-pressed': v === view, onclick: () => setQ('view', v) }))),
      el('button', { class: 'sm', text: 'Today', onclick: () => go(venueToday()) }),
      el('button', { class: 'sm', text: '‹', 'aria-label': 'Previous', onclick: () => go(shiftRange(view, date, -1)) }),
      el('button', { class: 'sm', text: '›', 'aria-label': 'Next', onclick: () => go(shiftRange(view, date, 1)) }),
      el('input', { type: 'date', value: date, onchange: (e) => go(e.target.value) }),
      el('strong', { text: range.label }),
      el('div', { class: 'topbar__spacer' }),
      el('select', { onchange: (e) => setQ('package', e.target.value) },
        el('option', { value: '', text: 'All packages', selected: !pkg }),
        CONFIG.packages.map((p) => el('option', { value: p.key, text: p.name, selected: p.key === pkg }))),
      el('select', { onchange: (e) => setQ('state', e.target.value) },
        el('option', { value: '', text: 'All states', selected: !state }),
        CONFIG.states.map((s) => el('option', {
          value: s, selected: s === state,
          text: s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
        }))));

    // Colour means nothing without a key to it, and these colours mean the
    // state of the money, which is not guessable from the colour alone.
    const legend = el('div', { class: 'callegend' },
      ['held', 'confirmed', 'paid', 'owing', 'cancelled'].map((tone) =>
        el('span', { class: 'callegend__item' },
          el('i', { class: `callegend__dot callegend__dot--${tone}` }),
          el('span', { text: toneLabel[tone] ?? tone }))),
      el('span', { class: 'callegend__item' },
        el('i', { class: 'callegend__dot callegend__dot--exclusive' }),
        el('span', { text: 'Whole venue' })),
      el('span', { class: 'callegend__item' },
        el('i', { class: 'callegend__dot callegend__dot--closed' }),
        el('span', { text: 'Closed' })));

    show(head, legend, view === 'month' ? monthGrid(range, bookings, go) : timeGrid(range, bookings, data.blocks, view));
  },

  async bookings() {
    const q = hashQuery();
    const go = () => { location.hash = `#/bookings?${q}`; };
    const set = (k, v) => { if (v) q.set(k, v); else q.delete(k); q.delete('offset'); go(); };
    show(skeleton());
    const data = await api(`/bookings?${q}`);
    const offset = Number(q.get('offset') ?? 0);
    const sort = q.get('sort') ?? 'created_at';
    const dir = q.get('dir') ?? 'desc';
    const csv = async () => { const r = await api(`/bookings?${new URLSearchParams([...q, ['format', 'csv']])}`, { raw: true }); download(await r.blob(), 'bookings.csv'); };
    const input = (name, label, type = 'text') => field(label, el('input', { name, type, value: q.get(name) ?? '', onchange: (e) => set(name, e.target.value) }));
    const select = (name, label, options) => field(label, el('select', { onchange: (e) => set(name, e.target.value) },
      el('option', { value: '', text: 'Any', selected: !q.get(name) }),
      options.map((o) => el('option', { value: o.value, text: o.label, selected: q.get(name) === o.value }))));

    const filters = el('form', { class: 'filters', onsubmit: (e) => e.preventDefault() },
      input('search', 'Search ref, name, email, phone'),
      isMultiResource() ? select('resource_key', 'Location', CONFIG.resources.map((r) => ({ value: r.key, label: r.name }))) : null,
      select('package_key', 'Package', CONFIG.packages.map((p) => ({ value: p.key, label: p.name }))),
      select('state', 'State', CONFIG.states.map((s) => ({ value: s, label: s }))),
      select('payment_status', 'Payment', CONFIG.payment_statuses.map((s) => ({
        value: s,
        label: s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
      }))),
      input('from_date', 'From', 'date'), input('to_date', 'To', 'date'),
      el('button', { type: 'button', class: 'sm', text: 'Export CSV', onclick: csv }));

    const sortBy = (col) => { const asc = q.get('sort') === col && q.get('dir') !== 'asc'; q.set('sort', col); q.set('dir', asc ? 'asc' : 'desc'); go(); };
    show(filters, table([
      { label: 'Ref', sort: 'ref', render: (r) => el('a', { href: '#', text: r.ref, onclick: (e) => { e.preventDefault(); openBookingPanel(r.id); } }) },
      { label: 'When', sort: 'local_date', render: (r) => whenLabel(r.local_date, r.local_start) },
      { label: 'Package', render: (r) => packageName(r.package_key) },
      ...(isMultiResource() ? [{ label: 'Resource', render: (r) => packageResources(r.package_key) }] : []),
      // The tag rides with the money, so an unconfirmed figure is never read
      // as a real one — in a list, a panel or a report.
      { label: 'State', sort: 'state', render: (r) => pill(bookingTone({ ...r, balance_owing_cents: Math.max(0, r.total_cents - r.paid_cents) })) },
      // Worked out from the cents, so a part-paid booking reads "Deposit paid"
      // rather than whatever the stored flag happens to say.
      { label: 'Payment', sort: 'payment_status', render: (r) => {
        const s = paymentState(r);
        return pill(s.tone, s.label);
      } },
      { label: 'Guests', sort: 'guests_total', key: 'guests_total', num: true },
      { label: 'Total', sort: 'total_cents', render: (r) => [money(r.total_cents), placeholderTag(r.package_key)], num: true },
      { label: 'Owing', render: (r) => (r.total_cents > r.paid_cents ? money(r.total_cents - r.paid_cents) : '—'), num: true },
    ], data.bookings, { onSort: sortBy, sort, dir, emptyText: 'No bookings match those filters.' }),
      el('div', { class: 'actions' },
        el('button', { class: 'sm', disabled: offset === 0, text: 'Previous', onclick: () => { q.set('offset', Math.max(0, offset - 50)); go(); } }),
        el('button', { class: 'sm', disabled: data.bookings.length < 50, text: 'Next', onclick: () => { q.set('offset', offset + 50); go(); } })));
  },

  async booking(id) {
    show(skeleton());
    const d = await api(`/bookings/${id}`);
    show(...bookingDetail(d));
  },

  // Taking a booking at the desk, with the same prices and the same free slots
  // the website would offer. The old form asked for "Adults" and "Children"
  // whatever the package was priced by, which meant a ticket-priced package
  // could not be booked here at all (the engine refuses it without tickets),
  // and a family that should have had the bundle was charged for singles.
  async new() {
    const pre = hashQuery();
    const state = {
      packageKey: pre.get('package') ?? CONFIG.packages[0]?.key,
      localDate: pre.get('date') ?? venueToday(),
      localStart: pre.get('start') ?? null,
      tickets: {},   // tierKey -> quantity
      bundles: {},   // `${bundleKey}:${compositionIndex}` -> quantity
      guests: { adults: 2, children: 0 },
      slots: [],
      quote: null,
      busy: false,
    };

    const pkgOf = () => findPackage(state.packageKey);
    const isTicketed = () => pkgOf()?.pricing_model === 'ticket_tiers';

    const ticketPayload = () => ({
      tickets: Object.entries(state.tickets).filter(([, q]) => q > 0).map(([tier_key, quantity]) => ({ tier_key, quantity })),
      bundles: Object.entries(state.bundles).filter(([, q]) => q > 0).map(([k, quantity]) => {
        const [bundle_key, idx] = k.split(':');
        return { bundle_key, composition_index: Number(idx), quantity };
      }),
    });

    const headcount = () => {
      if (!isTicketed()) return state.guests.adults + state.guests.children;
      const pkg = pkgOf();
      const fromTickets = Object.entries(state.tickets).reduce((n, [, q]) => n + q, 0);
      const fromBundles = Object.entries(state.bundles).reduce((n, [k, q]) => {
        const [key, idx] = k.split(':');
        const comp = pkg.bundles?.find((b) => b.key === key)?.compositions?.[Number(idx)] ?? {};
        return n + q * Object.values(comp).reduce((a, b) => a + b, 0);
      }, 0);
      return fromTickets + fromBundles;
    };

    const $slots = el('div', { class: 'slotpick' });
    const $summary = el('div', { class: 'panelbox summary' });
    const $errors = el('div');

    async function loadSlots() {
      const want = Math.max(1, headcount());
      setKids($slots, [el('p', { class: 'dim', text: 'Looking up free slots…' })]);
      try {
        const d = await publicApi(`/availability?package_key=${encodeURIComponent(state.packageKey)}&date=${state.localDate}&guests=${want}`);
        state.slots = d.slots ?? [];
      } catch (err) {
        state.slots = [];
        setKids($slots, [fail(err)]);
        return;
      }
      if (state.localStart && !state.slots.some((s) => s.local_start === state.localStart)) state.localStart = null;
      paintSlots();
    }

    function paintSlots() {
      if (!state.slots.length) {
        setKids($slots, [el('p', { class: 'empty', text: 'Nothing free that day for this many players.' })]);
        return;
      }
      setKids($slots, state.slots.map((s) => el('button', {
        type: 'button',
        class: `slot${s.local_start === state.localStart ? ' is-on' : ''}`,
        'aria-pressed': String(s.local_start === state.localStart),
        text: hhmm(s.local_start),
        onclick: () => { state.localStart = s.local_start; paintSlots(); refreshQuote(); },
      })));
    }

    async function refreshQuote() {
      const pkg = pkgOf();
      if (!pkg) return;
      const payload = isTicketed()
        ? { package_key: state.packageKey, ...ticketPayload() }
        : { package_key: state.packageKey, guests: state.guests };
      if (isTicketed() && payload.tickets.length === 0 && payload.bundles.length === 0) {
        state.quote = null;
        paintSummary();
        return;
      }
      try {
        state.quote = await publicApi('/quote', { method: 'POST', body: payload });
      } catch (err) {
        state.quote = { error: err.message };
      }
      paintSummary();
    }

    function paintSummary() {
      const pkg = pkgOf();
      const q = state.quote;
      const cap = CONFIG.guest_capacity;
      const rows = (q?.lines ?? []).map((l) => entryRow({
        when: '',
        what: l.kind === 'ticket' ? ticketName(state.packageKey, l.key) : addonName(l.key),
        sub: `${l.quantity} × ${money(l.unit_price_cents)}`,
        end: money(l.line_total_cents),
      }));
      setKids($summary, [
        head('Price', pkg?.name),
        placeholderTag(state.packageKey)
          ? el('p', { class: 'dim' }, 'These figures are not confirmed yet. ', placeholderTag(state.packageKey))
          : null,
        q?.error ? el('p', { class: 'bad', text: q.error })
          : q ? el('div', {},
              el('div', { class: 'rows' }, rows),
              el('dl', { class: 'kv' },
                el('dt', { text: 'Guests' }), el('dd', { text: `${headcount()}${cap ? ` of ${cap} on the course` : ''}` }),
                el('dt', { text: 'Total' }), el('dd', { text: money(q.total_cents) }),
                ...(q.deposit_cents ? [el('dt', { text: 'Deposit now' }), el('dd', { text: money(q.deposit_cents) })] : []),
                ...(q.collect_on_arrival_cents ? [el('dt', { text: 'On arrival' }), el('dd', { text: money(q.collect_on_arrival_cents) })] : [])))
            : el('p', { class: 'dim', text: isTicketed() ? 'Choose at least one ticket.' : 'Choose how many are coming.' }),
      ]);
    }

    // A stepper is one tap per player on a tablet, and it cannot be mistyped.
    function stepper(label, sub, get, set) {
      const out = el('output', { class: 'stepper__n', text: String(get()) });
      const bump = (by) => () => {
        set(Math.max(0, get() + by));
        out.textContent = String(get());
        refreshQuote();
        loadSlots();
      };
      return el('div', { class: 'stepper' },
        el('div', { class: 'stepper__label' }, el('b', { text: label }), sub ? el('span', { class: 'dim', text: sub }) : null),
        el('div', { class: 'stepper__ctl' },
          el('button', { type: 'button', class: 'sm', text: '−', 'aria-label': `One fewer ${label}`, onclick: bump(-1) }),
          out,
          el('button', { type: 'button', class: 'sm', text: '+', 'aria-label': `One more ${label}`, onclick: bump(1) })));
    }

    const $counts = el('div', { class: 'counts' });
    function paintCounts() {
      const pkg = pkgOf();
      if (!pkg) return;
      if (pkg.pricing_model === 'ticket_tiers') {
        setKids($counts, [
          ...(pkg.tiers ?? []).map((t) => stepper(
            t.name, money(t.price_cents),
            () => state.tickets[t.key] ?? 0,
            (v) => { state.tickets[t.key] = v; },
          )),
          ...(pkg.bundles ?? []).flatMap((b) => b.compositions.map((comp, i) => stepper(
            `${b.name}: ${Object.entries(comp).map(([k, n]) => `${n} ${tierNoun(ticketName(state.packageKey, k), n)}`).join(' + ')}`,
            money(b.price_cents),
            () => state.bundles[`${b.key}:${i}`] ?? 0,
            (v) => { state.bundles[`${b.key}:${i}`] = v; },
          ))),
        ]);
      } else {
        setKids($counts, [
          stepper('Adults', null, () => state.guests.adults, (v) => { state.guests.adults = v; }),
          stepper('Children', null, () => state.guests.children, (v) => { state.guests.children = v; }),
        ]);
      }
    }

    const submit = async (e) => {
      e.preventDefault();
      if (state.busy) return;
      setKids($errors, []);
      if (!state.localStart) { setKids($errors, [fail(new Error('Pick a start time.'))]); return; }
      const f = Object.fromEntries(new FormData(form));
      state.busy = true;
      try {
        const body = {
          package_key: state.packageKey,
          local_date: state.localDate,
          local_start: state.localStart,
          notes: f.notes || undefined,
          no_expiry: f.no_expiry === 'on' || undefined,
          customer: { name: f.name || undefined, email: f.email || undefined, phone: f.phone || undefined },
          // Ticket-priced packages are sold by ticket; the engine derives the
          // headcount from them and ignores any `guests` sent alongside.
          ...(isTicketed() ? ticketPayload() : { guests: state.guests }),
        };
        const r = await api('/bookings', { method: 'POST', body });
        location.hash = `#/booking/${r.booking?.id ?? r.id}`;
      } catch (err) {
        setKids($errors, [fail(err)]);
      } finally {
        state.busy = false;
      }
    };

    const form = el('form', { class: 'stack', onsubmit: submit },
      field('Package', el('select', {
        name: 'package_key', required: true,
        onchange: (e) => {
          state.packageKey = e.target.value;
          state.tickets = {}; state.bundles = {}; state.localStart = null;
          paintCounts(); paintSummary(); loadSlots();
        },
      }, CONFIG.packages.map((p) => el('option', { value: p.key, text: p.name, selected: p.key === state.packageKey })))),
      field('Date', el('input', {
        name: 'local_date', type: 'date', required: true, value: state.localDate,
        onchange: (e) => { state.localDate = e.target.value; state.localStart = null; loadSlots(); },
      })),
      el('div', {}, el('span', { class: 'fieldlabel', text: 'Who is coming' }), $counts),
      el('div', {}, el('span', { class: 'fieldlabel', text: 'Start time' }), $slots),
      field('Customer name', el('input', { name: 'name' })),
      field('Email', el('input', { name: 'email', type: 'email' })),
      field('Phone', el('input', { name: 'phone' })),
      field('Notes', el('input', { name: 'notes' })),
      el('label', { class: 'checkline' },
        el('input', { name: 'no_expiry', type: 'checkbox' }),
        el('span', {}, el('b', { text: 'Hold it indefinitely' }),
          el('span', { class: 'dim', text: ' Normally an unpaid booking is released after the hold time. Tick this for a phone booking you are holding until they pay.' }))),
      $errors,
      el('button', { class: 'primary', text: 'Create booking' }));

    show(head('New booking', 'Priced exactly as the website would price it'),
      el('div', { class: 'newsplit' }, form, $summary));

    paintCounts();
    paintSummary();
    await loadSlots();
  },

  async blocks() {
    show(skeleton());
    const from = `${addDays(venueToday(), -7)}T00:00:00Z`;
    const to = `${addDays(venueToday(), 120)}T00:00:00Z`;
    const { blocks } = await api(`/blocks?from_utc=${encodeURIComponent(from)}&to_utc=${encodeURIComponent(to)}`);
    const q = hashQuery();
    const form = el('form', { class: 'filters', onsubmit: async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      try {
        await api('/blocks', { method: 'POST', body: { resource_key: f.resource_key || null, from_utc: venueLocalToUTC(f.from), to_utc: venueLocalToUTC(f.to), reason: f.reason } });
        location.hash = '#/blocks';
        route();
      } catch (err) { form.append(fail(err)); }
    } },
      field('Resource (blank = whole venue)', el('input', { name: 'resource_key' })),
      field('From', el('input', { name: 'from', type: 'datetime-local', required: true, value: q.get('from') ?? '' })),
      field('To', el('input', { name: 'to', type: 'datetime-local', required: true, value: q.get('to') ?? '' })),
      field('Reason', el('input', { name: 'reason', required: true })),
      el('button', { class: 'primary', text: 'Add block' }));
    show(head('Add a closure'), form,
      el('div', { style: 'margin-top:16px' }, table([
        { label: 'Resource', render: (r) => r.resource_key ?? 'Whole venue' },
        { label: 'During', render: (r) => formatRange(r.during) },
        { label: 'Reason', key: 'reason' },
        // Deleting a closure reopens the venue for that time, so it asks first
        // and reports a failure instead of swallowing it.
        { label: '', render: (r) => {
          const cell = el('span');
          const reset = () => setKids(cell, [el('button', {
            class: 'danger sm', text: 'Remove', onclick: () => setKids(cell, [
              el('span', { class: 'confirmline' },
                el('span', { text: 'Reopen this time?' }),
                el('button', {
                  class: 'danger sm', text: 'Remove',
                  onclick: safely(async () => { await api(`/blocks/${r.id}`, { method: 'DELETE' }); route(); }, cell),
                }),
                el('button', { class: 'ghost sm', text: 'Keep', onclick: reset })),
            ]),
          })]);
          reset();
          return cell;
        } },
      ], blocks, { emptyText: 'No closures scheduled.' })));
  },

  async customers() {
    const search = hashQuery().get('search') ?? '';
    show(skeleton());
    const { customers } = await api(`/customers?search=${encodeURIComponent(search)}`);
    show(
      el('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); location.hash = `#/customers?search=${encodeURIComponent(e.target.search.value)}`; } },
        field('Search', el('input', { name: 'search', value: search, placeholder: 'Name, email or phone' })), el('button', { class: 'sm', text: 'Search' })),
      table([
        { label: 'Name', render: (r) => el('a', { href: `#/customer/${r.id}`, text: r.name ?? '(none)' }) },
        { label: 'Email', key: 'email' }, { label: 'Phone', key: 'phone_e164' },
      ], customers, { emptyText: 'No customers found.' }));
  },

  async customer(id) {
    show(skeleton());
    const d = await api(`/customers/${id}`);
    const c = d.customer;
    show(el('p', {}, el('a', { href: '#/customers', text: 'Back to customers' })),
      head(c.name ?? '(anonymised)', `${c.email ?? ''} ${c.phone_e164 ?? ''}`.trim() || null), el('div', {},
        el('div', { class: 'actions' },
          el('button', { class: 'sm', text: 'Export data (JSON)', onclick: async () => download(new Blob([JSON.stringify(await api(`/customers/${id}/export`), null, 2)], { type: 'application/json' }), `customer-${id}.json`) })),
        actionForm({ label: 'Anonymise customer', danger: true, needsReason: false, run: () => api(`/customers/${id}/anonymise`, { method: 'POST' }).then(route) })),
      el('div', { style: 'margin-top:16px' },
        table([
          { label: 'Ref', render: (r) => el('a', { href: '#', text: r.ref, onclick: (e) => { e.preventDefault(); openBookingPanel(r.id); } }) },
          { label: 'Date', render: (r) => dayLabel(r.local_date) },
          { label: 'State', render: (r) => pill(bookingTone({ ...r, balance_owing_cents: 0 })) },
          { label: 'Total', render: (r) => [money(r.total_cents), placeholderTag(r.package_key)], num: true },
        ], d.bookings, { emptyText: 'No bookings yet.' })));
  },

  async reports() {
    const date = hashQuery().get('date') ?? venueToday();
    show(skeleton());
    const monthStart = `${date.slice(0, 8)}01`;
    const [rs, rev] = await Promise.all([
      api(`/reports/run-sheet?date=${date}`),
      api(`/reports/revenue?from_date=${monthStart}&to_date=${date}&group_by=day`),
    ]);
    const fp = CONFIG.has_food_addons ? await api(`/reports/food-prep?date=${date}`) : null;
    show(
      el('div', { class: 'reports-page' },
      el('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); location.hash = `#/reports?date=${e.target.date.value}`; } },
        field('Date', el('input', { name: 'date', type: 'date', value: date })),
        el('button', { class: 'sm', text: 'Go' }),
        el('button', { type: 'button', class: 'sm', text: 'Print run sheet', onclick: () => window.print() })),
      // The desk works this with a phone in one hand: who is coming, how to
      // reach them, and whether they are already here.
      el('div', { class: 'stackblock runsheet' }, head('Run sheet', dayLabel(date, { long: true })),
        table([
          { label: 'Time', render: (r) => hhmm(r.local_start) }, { label: 'Ref', key: 'ref' },
          ...(isMultiResource() ? [{ label: 'Resource', render: (r) => packageResources(r.package_key) }] : []),
          { label: 'Name', key: 'customer_name' },
          { label: 'Phone', key: 'customer_phone' },
          { label: 'Package', key: 'package_name' },
          { label: 'Guests', render: (r) => `${r.guests_total - r.guests_children} adults, ${r.guests_children} children` },
          { label: 'Arrived', render: (r) => r.arrived
            ? pill('paid', 'Arrived')
            : el('button', { class: 'sm', type: 'button', text: 'Check in', onclick: async (e) => {
                e.target.disabled = true;
                try { await api(`/bookings/${r.id}/arrived`, { method: 'POST' }); } catch { /* row just won't update */ }
                route();
              } }) },
          { label: 'Notes', key: 'notes' }, { label: 'Dietary', key: 'dietary_notes' },
          { label: 'On arrival', render: (r) => money(r.collect_on_arrival_cents), num: true },
        ], rs.run_sheet, { emptyText: 'Nothing booked that day.' })),
      fp ? el('div', { class: 'stackblock' }, el('div', {}, head('For the kitchen'),
        table([{ label: 'Slot', render: (r) => hhmm(r.local_start) }, { label: 'Add-on', key: 'addon_key' }, { label: 'Variant', key: 'variant_key' }, { label: 'Qty', key: 'quantity', num: true }], fp.aggregated, { emptyText: 'No food to prepare.' }),
        fp.malformed_bookings?.length ? el('p', { class: 'err', text: `Missing required food choice: ${fp.malformed_bookings.map((m) => m.ref).join(', ')}` }) : null)) : null,
      el('div', { class: 'stackblock' }, el('div', {}, head('Revenue', 'month to date'),
        table([
          { label: 'Day', render: (r) => dayLabel(r.period) }, { label: 'Package', render: (r) => packageName(r.package_key) },
          { label: 'Bookings', key: 'booking_count', num: true },
          { label: 'Total', render: (r) => [money(r.total_cents), placeholderTag(r.package_key)], num: true },
          { label: 'Paid', render: (r) => money(r.paid_cents), num: true },
          { label: 'Refunded', render: (r) => money(r.refunded_cents), num: true },
          { label: 'GST', render: (r) => money(r.tax_cents), num: true },
        ], rev.revenue, { emptyText: 'No revenue in this period.' })))));
  },

  async audit() {
    const q = hashQuery();
    show(skeleton());
    const { entries } = await api(`/audit-log?${q}`);
    const f = (n, l) => field(l, el('input', { name: n, value: q.get(n) ?? '' }));
    show(
      el('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); location.hash = `#/audit?${new URLSearchParams([...new FormData(e.target)].filter(([, v]) => v))}`; } },
        f('actor_id', 'Actor'), f('entity', 'Entity'), f('from_date', 'From (ISO)'), f('to_date', 'To (ISO)'), el('button', { class: 'sm', text: 'Filter' })),
      table([
        { label: 'When', render: (r) => stampLabel(r.at) },
        { label: 'Who', render: (r) => actorLabel(r) },
        { label: 'Action', render: (r) => auditLabel(r.action) },
        { label: 'Entity', render: (r) => `${r.entity} ${r.entity_id}` },
      ], entries, { emptyText: 'No audit entries.' }));
  },
};

async function foodPrepBlock(date) {
  try {
    const fp = await api(`/reports/food-prep?date=${date}`);
    return el('div', { class: 'stackblock' },
      head('For the kitchen'),
      fp.aggregated.length
        ? el('div', { class: 'rows' }, fp.aggregated.map((r) => entryRow({
            when: hhmm(r.local_start),
            what: `${r.quantity} × ${addonName(r.addon_key)}`,
            sub: r.variant_key,
          })))
        : el('p', { class: 'empty', text: 'Nothing to prepare today.' }));
  } catch { return null; }
}

/* ---- calendar rendering ------------------------------------------------- */
function mondayOf(dateStr) {
  const d = parseISO(dateStr);
  const shift = (d.getDay() + 6) % 7; // Monday-first
  d.setDate(d.getDate() - shift);
  return iso(d);
}
function calendarRange(view, date) {
  if (view === 'day') return { from: date, to: date, days: [date], label: dayLabel(date, { long: true }) };
  if (view === 'week') {
    const from = mondayOf(date);
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    return { from, to: days[6], days, label: `${dayLabel(from)} – ${dayLabel(days[6])}` };
  }
  const d = parseISO(date);
  const first = `${date.slice(0, 8)}01`;
  const last = iso(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  const gridStart = mondayOf(first);
  const days = [];
  for (let s = gridStart; days.length < 42; s = addDays(s, 1)) days.push(s);
  return { from: gridStart, to: days[41], days, monthOf: date.slice(0, 7), label: parseISO(first).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) };
}
const shiftRange = (view, date, n) => (view === 'day' ? addDays(date, n) : view === 'week' ? addDays(date, 7 * n) : iso(new Date(parseISO(date).getFullYear(), parseISO(date).getMonth() + n, 1)));

const PX_PER_MIN = 1.0;

// Lay overlapping bookings side by side. Lanes are counted per CLUSTER of
// genuinely overlapping bookings, not per day: one busy hour must not squeeze
// every other booking that day into an unreadable sliver.
function laneOut(items) {
  const sorted = items.sort((a, b) => a.start - b.start || a.end - b.end);
  let cluster = [];
  let clusterEnd = -1;
  const close = () => {
    const lanes = [];
    for (const it of cluster) {
      let placed = false;
      for (let i = 0; i < lanes.length; i += 1) {
        if (lanes[i] <= it.start) { lanes[i] = it.end; it.lane = i; placed = true; break; }
      }
      if (!placed) { it.lane = lanes.length; lanes.push(it.end); }
    }
    for (const it of cluster) it.lanes = Math.max(1, lanes.length);
    cluster = [];
    clusterEnd = -1;
  };
  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) close();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  if (cluster.length) close();
}

function timeGrid(range, bookings, blocks, view) {
  const fromMin = CONFIG.day_window?.from_min ?? 480;
  const toMin = CONFIG.day_window?.to_min ?? 1200;
  const height = (toMin - fromMin) * PX_PER_MIN;
  const cols = `64px repeat(${range.days.length}, minmax(0, 1fr))`;
  const today = venueToday();

  const head = el('div', { class: 'calgrid__head', style: `grid-template-columns:${cols}` },
    el('div', {}),
    range.days.map((d) => el('div', { class: d === today ? 'is-today' : null, text: dayHeadLabel(d, view === 'day') })));

  // hour axis
  const axis = el('div', { class: 'callane calaxis', style: `height:${height}px;position:relative` });
  for (let m = Math.ceil(fromMin / 60) * 60; m < toMin; m += 60) {
    axis.append(el('span', { style: `position:absolute;top:${(m - fromMin) * PX_PER_MIN}px;right:8px`, text: timeLabel(m) }));
  }

  const lanes = range.days.map((day) => {
    const lane = el('div', { class: 'callane', style: `height:${height}px` });
    // hour lines
    for (let m = Math.ceil(fromMin / 60) * 60; m < toMin; m += 30) {
      lane.append(el('div', { class: m % 60 === 0 ? 'calhour' : 'calhour calhour--half', style: `position:absolute;left:0;right:0;top:${(m - fromMin) * PX_PER_MIN}px` }));
    }
    // blocks (hatched) — a venue-wide closure covers the lane
    for (const bl of blocks) {
      const a = venueLocal(bl.from_utc);
      const b = venueLocal(bl.to_utc);
      if (a.date > day || b.date < day) continue;
      const s = a.date === day ? a.minutes : fromMin;
      const e = b.date === day ? b.minutes : toMin;
      if (e <= fromMin || s >= toMin) continue;
      const top = (Math.max(s, fromMin) - fromMin) * PX_PER_MIN;
      const h = (Math.min(e, toMin) - Math.max(s, fromMin)) * PX_PER_MIN;
      lane.append(el('div', { class: 'calblock', style: `top:${top}px;height:${h}px` }, el('span', { text: bl.reason ?? 'Closed' })));
    }
    // bookings
    const items = bookings.filter((b) => b.local_date === day).map((b) => {
      const start = minsOf(b.local_start);
      return { b, start, end: start + b.duration_min };
    });
    laneOut(items);
    // Above a few abreast a block is a sliver with "10:" and "6 g" in it, which
    // tells nobody anything. Keep the ones that still fit and collapse the rest
    // into a chip that opens the day, where there is room to read them.
    //
    // How many fit depends on the column, not on a fixed number: a seven-column
    // week on a laptop gives each day about 150px, and splitting that three ways
    // leaves 50px — not enough for a time and a name. Measured from the real
    // width rather than guessed from the viewport.
    // The lane is not in the document yet, so its own width is still 0 —
    // measure the column from the content area the grid is about to fill.
    const AXIS_PX = 56;
    const columnPx = Math.max(60, (($app.clientWidth || 900) - AXIS_PX) / Math.max(1, range.days.length));
    const MAX_LANES = columnPx < 200 ? 2 : 3;
    const overflowByLane = new Map();
    for (const it of items) {
      const exclusive = findPackage(it.b.package_key)?.exclusive;
      const top = (it.start - fromMin) * PX_PER_MIN;
      const h = Math.max(22, (it.end - it.start) * PX_PER_MIN);

      if (it.lane >= MAX_LANES && !exclusive) {
        const key = Math.round(top);
        overflowByLane.set(key, (overflowByLane.get(key) ?? 0) + 1);
        continue;
      }

      const tone = bookingTone(it.b);
      // An exclusive hire has the venue to itself, so it is drawn across the
      // whole column: sharing the width implies something else could sit beside
      // it, which is exactly what the engine refuses to allow.
      const lanes = exclusive ? 1 : Math.min(it.lanes, MAX_LANES);
      const slot = exclusive ? 0 : it.lane;
      const w = 100 / lanes;
      lane.append(el('button', {
        class: `calev calev--${tone}${exclusive ? ' calev--exclusive' : ''}`,
        style: `top:${top}px;height:${h}px;left:calc(${slot * w}% + 3px);width:calc(${w}% - 6px)`,
        title: `${it.b.ref}, ${packageName(it.b.package_key)}, ${it.b.guests_total} guests${it.b.customer_name ? `, ${it.b.customer_name}` : ''}${exclusive ? ' — whole venue' : ''}`,
        onclick: () => openBookingPanel(it.b.id),
      },
        el('b', { text: `${hhmm(it.b.local_start)} ${packageName(it.b.package_key)}` }),
        el('span', { text: `${it.b.guests_total} guest${it.b.guests_total === 1 ? '' : 's'}${it.b.customer_name ? `, ${it.b.customer_name}` : ''}` })));
    }
    for (const [top, n] of overflowByLane) {
      lane.append(el('button', {
        class: 'calmore',
        style: `top:${top + 2}px`,
        title: `${n} more at this time — open the day to see them`,
        text: `+${n}`,
        onclick: () => { location.hash = `#/calendar?view=day&date=${day}`; },
      }));
    }
    // drag-select an empty range → create a block or a booking
    enableDragSelect(lane, day, fromMin, height);
    return lane;
  });

  const body = el('div', { class: 'calgrid__body', style: `grid-template-columns:${cols}` }, axis, lanes);

  // capacity strip under each day
  const capRow = CONFIG.guest_capacity
    ? el('div', { style: `display:grid;grid-template-columns:${cols}` },
        el('div', { class: 'calcap', style: 'justify-content:flex-end', text: 'Peak' }),
        range.days.map((day) => {
          const { peak, atMin, exclusive } = peakAt(bookings.filter((b) => b.local_date === day), fromMin, toMin, CONFIG.guest_capacity);
          const pct = Math.min(100, Math.round((peak / CONFIG.guest_capacity) * 100));
          return el('div', {
            class: 'calcap',
            title: peak === 0 ? 'Nothing booked' : exclusive
              ? `Private hire holds the whole venue at ${timeLabel(atMin)}`
              : `Busiest at ${timeLabel(atMin)}: ${peak} of ${CONFIG.guest_capacity} on the course`,
          },
            el('span', { text: `${peak}/${CONFIG.guest_capacity}` }),
            el('span', { class: 'calcap__bar' }, el('span', { class: `calcap__fill${pct >= 100 ? ' is-full' : ''}`, style: `width:${pct}%;display:block` })));
        }))
    : null;

  return el('div', { class: 'calgrid' }, head, body, capRow);
}

// The most guests on the course at any one moment that day — the number that
// actually tells staff how full they are, rather than a daily total.
// The busiest fifteen minutes of a day: how many people are on the course at
// once, and when. NOT the day's running total — a venue that takes 78 people
// across twelve hours is not over a capacity of 40, and showing it as 78/40
// turns a normal day red.
//
// A package that consumes the venue (`units: "all"`, an exclusive private
// hire) occupies ALL of it for its duration and buffers, whatever its own
// headcount: a 25-person private session on a 40-player course leaves nothing
// for anyone else. Counting its guests instead read 25/40 and implied there
// was room, which is how the calendar came to show public rounds alongside a
// private booking the engine would in fact refuse.
function peakAt(dayBookings, fromMin, toMin, capacity) {
  let peak = 0;
  let peakMin = null;
  let exclusive = false;
  for (let m = fromMin; m < toMin; m += 15) {
    let n = 0;
    let blocksEverything = false;
    for (const b of dayBookings) {
      if (b.state === 'cancelled' || b.state === 'expired' || b.state === 'no_show') continue;
      const pkg = findPackage(b.package_key);
      const before = pkg?.buffer_before_min ?? 0;
      const after = pkg?.buffer_after_min ?? 0;
      const s = minsOf(b.local_start);
      if (m < s - before || m >= s + b.duration_min + after) continue;
      if (pkg?.exclusive) { blocksEverything = true; n = Math.max(n, capacity || b.guests_total); }
      else n += b.guests_total;
    }
    if (n > peak) { peak = n; peakMin = m; exclusive = blocksEverything; }
  }
  return { peak, atMin: peakMin, exclusive };
}

// Kept for the calendar's per-day footer, which wants the number alone.
const peakGuests = (dayBookings, fromMin, toMin, capacity) =>
  peakAt(dayBookings, fromMin, toMin, capacity).peak;

function enableDragSelect(lane, day, fromMin, height) {
  let startY = null;
  let marker = null;
  const toMinutes = (y) => fromMin + Math.round((y / PX_PER_MIN) / 15) * 15;
  lane.addEventListener('pointerdown', (e) => {
    if (e.target !== lane && !e.target.classList.contains('calhour')) return; // only empty space
    startY = e.offsetY;
    marker = el('div', { class: 'calsel', style: `top:${startY}px;height:2px` });
    lane.append(marker);
    lane.setPointerCapture(e.pointerId);
  });
  lane.addEventListener('pointermove', (e) => {
    if (startY === null || !marker) return;
    const top = Math.min(startY, e.offsetY);
    marker.style.top = `${top}px`;
    marker.style.height = `${Math.abs(e.offsetY - startY)}px`;
  });
  lane.addEventListener('pointerup', (e) => {
    if (startY === null) return;
    const a = toMinutes(Math.min(startY, e.offsetY));
    const b = toMinutes(Math.max(startY, e.offsetY));
    marker?.remove();
    marker = null;
    startY = null;
    if (b - a < 15) return;
    askRangeAction(day, a, b);
  });
}

function askRangeAction(day, fromM, toM) {
  const panel = openPanel(() => {});
  const local = (m) => `${day}T${timeLabel(m)}`;
  setKids(panel, [
    el('div', { class: 'panel__head' }, el('h2', { text: 'New for this time' }), el('div', { class: 'topbar__spacer' }),
      el('button', { class: 'ghost sm', text: '×', 'aria-label': 'Close', onclick: () => closePanel() })),
    el('p', { class: 'dim', text: `${dayLabel(day, { long: true })}, ${timeLabel(fromM)} to ${timeLabel(toM)}` }),
    el('div', { class: 'actions' },
      el('a', { class: 'btn primary', href: `#/new?date=${day}&start=${timeLabel(fromM)}`, text: 'Add a booking', onclick: () => closePanel() }),
      el('a', { class: 'btn', href: `#/blocks?from=${local(fromM)}&to=${local(toM)}`, text: 'Close this time', onclick: () => closePanel() })),
  ]);
}

function monthGrid(range, bookings, go) {
  const today = venueToday();
  const byDay = new Map();
  for (const b of bookings) {
    if (!byDay.has(b.local_date)) byDay.set(b.local_date, []);
    byDay.get(b.local_date).push(b);
  }
  const head = el('div', { class: 'calgrid__head', style: 'grid-template-columns:repeat(7,1fr)' },
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => el('div', { text: d })));
  const grid = el('div', { class: 'calmonth' }, range.days.map((day) => {
    const list = byDay.get(day) ?? [];
    const out = range.monthOf && !day.startsWith(range.monthOf);
    return el('div', { class: `calmonth__day${day === today ? ' is-today' : ''}${out ? ' is-out' : ''}` },
      el('button', { class: 'calmonth__num ghost sm', text: String(Number(day.slice(8))), onclick: () => { location.hash = `#/calendar?view=day&date=${day}`; } }),
      list.slice(0, 3).map((b) => el('button', { class: `calev calev--${bookingTone(b)}`, onclick: () => openBookingPanel(b.id) },
        el('b', { text: `${hhmm(b.local_start)} ${packageName(b.package_key)}` }))),
      list.length > 3 ? el('button', { class: 'ghost sm', text: `+${list.length - 3} more`, onclick: () => go(day) }) : null);
  }));
  return el('div', {}, head, grid);
}

/* ---- shell -------------------------------------------------------------- */
const NAV = [
  ['overview', 'Overview'], ['calendar', 'Calendar'], ['bookings', 'Bookings'],
  ['customers', 'Customers'], ['blocks', 'Blocks'], ['reports', 'Reports'], ['audit', 'Audit'],
];

const TITLES = { booking: 'Booking', customer: 'Customer', new: 'New booking' };

/* ---- Light and dark -----------------------------------------------------
   Three states, because a front desk is a real room: follow the device, or
   override it when the room does not match the time of day. The choice is
   remembered on this device. */
const THEMES = ['system', 'light', 'dark'];
const themeLabel = { system: 'Match device', light: 'Light', dark: 'Dark' };

function readTheme() {
  try { return THEMES.includes(localStorage.getItem('adminTheme')) ? localStorage.getItem('adminTheme') : 'system'; }
  catch { return 'system'; }
}
function applyTheme(t) {
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('adminTheme', t); } catch { /* private mode: it just won't persist */ }
}
// Sun, moon, or the half-filled circle that means "follow the device". A word
// in the corner reads like a label for something rather than a control.
const THEME_ICON = {
  system: ['M12 3a9 9 0 0 0 0 18z', 'M12 3a9 9 0 0 1 0 18a9 9 0 0 1 0-18z'],
  light: ['M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10z', 'M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19'],
  dark: ['M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z'],
};
function themeIcon(theme) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of THEME_ICON[theme] ?? THEME_ICON.system) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
function themeButton() {
  const paint = (theme) => {
    btn.replaceChildren(themeIcon(theme));
    btn.title = `Appearance: ${themeLabel[theme]}`;
    btn.setAttribute('aria-label', `Appearance: ${themeLabel[theme]}. Click to change.`);
  };
  const cycle = () => {
    const next = THEMES[(THEMES.indexOf(readTheme()) + 1) % THEMES.length];
    applyTheme(next);
    paint(next);
  };
  const btn = el('button', { class: 'ghost sm icon-btn', onclick: cycle });
  paint(readTheme());
  return btn;
}
applyTheme(readTheme());

function paintShell(current, routeName = current) {
  const b = CONFIG?.branding ?? {};
  if (b.accent_color) document.documentElement.style.setProperty('--accent', b.accent_color);
  const name = CONFIG?.venue?.name ?? 'Admin';
  $brand.replaceChildren(
    b.logo_url ? el('img', { src: b.logo_url, alt: '' }) : el('div', { class: 'brand__mark', text: name.slice(0, 1).toUpperCase() }),
    el('div', {}, el('div', { class: 'brand__name', text: name }), el('div', { class: 'brand__sub', text: 'Admin' })));
  $nav.replaceChildren(...NAV.map(([k, l]) => el('a', { href: `#/${k}`, 'aria-current': k === current ? 'page' : null }, icon(k), l)));
  $foot.replaceChildren(themeButton(), el('button', { class: 'ghost sm', text: 'Sign out', onclick: () => { sessionStorage.removeItem('adminToken'); location.reload(); } }));
  // setKids, not replaceChildren: a null child would be printed as the text
  // "null" rather than skipped.
  setKids($topbar, [
    el('h1', { text: TITLES[routeName] ?? NAV.find(([k]) => k === current)?.[1] ?? 'Admin' }),
    el('div', { class: 'topbar__spacer' }),
    // A "Calendar" button on the Calendar page is noise; the top-right actions
    // are whatever is useful from where you are.
    current === 'calendar' ? null : el('a', { class: 'btn sm', href: '#/calendar', text: 'Calendar' }),
    current === 'new' ? null : el('a', { class: 'btn primary sm', href: '#/new', text: '+ New booking' }),
  ]);
}

// The sign-in screen is the first thing anyone sees, and it runs BEFORE
// /admin/config has loaded — so the venue's name comes from the page title the
// server rendered, and its colour from brand.css. "Bearer token" is what the
// thing is called in the API, not what a person at a front desk would call it.
function signIn(message = null) {
  const name = VENUE_NAME || 'Admin';
  $brand.replaceChildren(
    el('div', { class: 'brand__mark', text: name.slice(0, 1).toUpperCase() }),
    el('div', {}, el('div', { class: 'brand__name', text: name }), el('div', { class: 'brand__sub', text: 'Admin' })));
  $nav.replaceChildren();
  $foot.replaceChildren(themeButton());
  $topbar.replaceChildren(el('h1', { text: 'Sign in' }));
  show(el('div', { class: 'panelbox', style: 'max-width:420px' },
    head('Sign in', `${name} booking admin`),
    message ? el('p', { class: 'dim', text: message }) : null,
    el('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); sessionStorage.setItem('adminToken', e.target.token.value.trim()); boot(); } },
      field('Staff access key', el('input', { name: 'token', type: 'password', required: true, autocomplete: 'off' })),
      el('p', { class: 'dim', style: 'margin:0;font-size:0.82rem', text: 'Ask your manager for your access key.' }),
      el('button', { class: 'primary', text: 'Sign in' }))));
}

async function route() {
  // Changing the hash fires this, and that can happen while boot() is still
  // fetching: following a link within the first moment of a cold load, or
  // landing on /admin/ and being sent to #/overview. Views read CONFIG, so
  // wait for boot rather than render against a null one.
  try { await ready; } catch { return; } // boot has already shown the failure
  if (!CONFIG) return;

  closePanel(); // a panel belongs to the view that opened it
  const [name = 'overview', id] = location.hash.replace(/^#\//, '').split('?')[0].split('/');
  const view = views[name] ?? views.overview;
  paintShell(views[name] ? name : 'overview', name);
  try { await view(id); announce(`${name} loaded`); }
  catch (err) {
    if (/Authentication|Not allowed|token|Unauthorized/i.test(err.message)) { sessionStorage.removeItem('adminToken'); signIn(); }
    else show(fail(err));
  }
}

async function boot() {
  if (!getToken()) return signIn();
  ready = Promise.all([api('/config'), api('/me')]);
  try { [CONFIG, ME] = await ready; }
  catch (err) {
    if (/Authentication|Not allowed|token|Unauthorized/i.test(err.message)) { sessionStorage.removeItem('adminToken'); return signIn(); }
    return show(fail(err));
  }
  await route();
}

addEventListener('hashchange', route);
boot();
