// Shared booking flow (BUILD.md section 11). Same structure for every venue;
// look and copy come from the theme (tokens.css, strings.json). The client
// never computes a price that matters: every figure shown is the server's.
import { h } from '/core-web/ui/dom.js';
import { toast } from '/core-web/ui/toast.js';
import { skeleton } from '/core-web/ui/skeleton.js';
import { createPriceTicker } from '/core-web/ui/ticker.js';
import { createCountdown } from '/core-web/countdown.js';

const $flow = document.getElementById('flow');
const $live = document.getElementById('live');
const state = { cfg: null, client: null, S: null, pkg: null, month: null, date: null, slot: null, guests: { adults: 2, children: 0 }, addons: [], details: {}, hold: null, quote: null, countdown: null };
const money = (c) => `$${(c / 100).toFixed(2)}`;
const fmt = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k]);
const announce = (t) => { $live.textContent = t; };

// ---- API ---------------------------------------------------------------
const token = () => sessionStorage.getItem('customerToken');
async function api(path, { method = 'GET', body, auth } = {}) {
  const res = await fetch(path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { Authorization: `Bearer ${token()}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data?.error?.message ?? state.S.errors.generic); e.code = data?.error?.code; e.status = res.status; throw e; }
  return data;
}

// ---- Sign in: dev adapter (local/test) or Firebase (production) ----------
async function signIn(name, email) {
  if (state.client.authAdapter === 'dev') {
    sessionStorage.setItem('customerToken', btoa(JSON.stringify({ uid: `dev-${email}`, email, role: 'customer' })));
    return;
  }
  const app = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js');
  const auth = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js');
  const fb = app.initializeApp(state.client.firebaseWebConfig);
  const cred = await auth.signInWithPopup(auth.getAuth(fb), new auth.GoogleAuthProvider());
  sessionStorage.setItem('customerToken', await cred.user.getIdToken());
}

// ---- Layout ----------------------------------------------------------------
function stepper(index) {
  return h('ol', { class: 'steps', 'aria-label': 'Progress' }, state.S.steps.map((label, i) => h('li', { class: i < index ? 'done' : '', 'aria-current': i === index ? 'step' : null, title: label }, h('span'), h('span', { class: 'visually-hidden' }, label))));
}
function view(index, ...nodes) {
  state.countdown?.stop();
  $flow.dataset.step = String(index); // styling hook for venue overrides.css
  $flow.replaceChildren(stepper(index), ...nodes);
  $flow.focus({ preventScroll: true });
  announce(state.S.steps[index]);
}
function busyButton(label, onclick, cls = 'btn btn-primary') {
  const b = h('button', { class: cls, type: 'button' }, label);
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-busy') === 'true') return; // no double submit
    b.setAttribute('aria-busy', 'true'); b.disabled = true;
    try { await onclick(); } catch (e) { toast(e.message, { kind: 'error' }); } finally { b.removeAttribute('aria-busy'); b.disabled = false; }
  });
  return b;
}

// ---- 1. Package ----------------------------------------------------------
function stepPackage() {
  view(0, h('h1', {}, state.S.package.title), h('div', { class: 'grid' }, state.cfg.packages.map((p) => {
    const details = h('div', { hidden: true, id: `inc-${p.key}` }, h('p', { class: 'muted' }, `${p.duration_min} min · ${p.guests.min}–${p.guests.max} guests`));
    const toggle = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': details.id, onclick: () => { const open = toggle.getAttribute('aria-expanded') === 'true'; toggle.setAttribute('aria-expanded', String(!open)); details.hidden = open; } }, state.S.package.included);
    return h('article', { class: 'card' }, h('h2', {}, p.name), h('p', { class: 'price' }, p.pricing.model === 'flat' ? money(p.pricing.flat_cents) : ''), toggle, details,
      h('div', {}, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { state.pkg = p; state.date = state.slot = null; stepDate(); } }, state.S.package.choose)));
  })));
}

// ---- 2. Date + slot ------------------------------------------------------
async function stepDate() {
  const now = new Date();
  state.month ??= `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [y, m] = state.month.split('-').map(Number);
  const cal = h('div', { class: 'cal', role: 'group', 'aria-label': state.month }, skeleton([2, 2, 2]));
  const slots = h('div', { class: 'slot-grid', 'aria-live': 'polite' });
  const next = h('button', { class: 'btn btn-primary', type: 'button', disabled: !state.slot, onclick: stepGuests }, 'Next');
  const shift = (d) => { const dt = new Date(Date.UTC(y, m - 1 + d, 1)); state.month = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`; stepDate(); };
  view(1, h('h1', {}, state.S.date.title), h('div', { class: 'card' }, h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => shift(-1) }, state.S.date.prev), h('strong', {}, state.month), h('button', { class: 'btn', type: 'button', onclick: () => shift(1) }, state.S.date.next)), cal), slots, h('p', {}, next));
  const avail = await api(`/api/public/availability?packageKey=${state.pkg.key}&month=${state.month}`);
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  cal.replaceChildren(...Array.from({ length: lead }, () => h('span')), ...avail.days.map((d) => h('button', { type: 'button', disabled: !d.available, 'aria-pressed': String(state.date === d.date), 'aria-label': d.date, onclick: () => pickDay(d.date) }, String(Number(d.date.slice(8))))));
  async function pickDay(date) {
    state.date = date; state.slot = null; next.disabled = true;
    cal.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('aria-label') === date)));
    slots.replaceChildren(skeleton([2]));
    const day = await api(`/api/public/availability?packageKey=${state.pkg.key}&date=${date}&guests=${state.guests.adults + state.guests.children}`);
    slots.replaceChildren(...(day.slots.length ? day.slots.map((s) => h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', onclick: (e) => { state.slot = s.localStart; slots.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); next.disabled = false; announce(`${s.localStart} selected`); } }, s.localStart)) : [h('p', { class: 'muted' }, state.S.date.none)]));
  }
  if (state.date) pickDay(state.date);
}

// ---- 3. Guests + add-ons ---------------------------------------------------
function stepGuests() {
  const total = h('span', { class: 'price', 'aria-live': 'polite' }, '');
  const tick = createPriceTicker(total, money);
  const err = h('p', { class: 'field-error', role: 'alert' });
  const num = (key) => h('input', { type: 'number', inputmode: 'numeric', min: 0, step: 1, value: state.guests[key], onchange: (e) => { state.guests[key] = Math.floor(Number(e.target.value)); requote(); } });
  const addonBlocks = state.pkg.addons.map((key) => {
    const a = state.cfg.addons.find((x) => x.key === key);
    const sel = { addonKey: key, variants: a.variants.map((v) => ({ variantKey: v.key, quantity: 0 })) };
    state.addons = state.addons.filter((s) => s.addonKey !== key);
    const target = a.selection === 'split_across_variants' ? state.guests.adults + state.guests.children : 1;
    const bar = h('div', { class: 'meter', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': target }, h('span'));
    const status = h('p', { 'aria-live': 'polite' });
    const sync = () => {
      const have = sel.variants.reduce((n, v) => n + v.quantity, 0);
      sel.selectionQuantity = target;
      bar.firstChild.style.width = `${Math.min(100, (have / target) * 100)}%`;
      bar.classList.toggle('is-over', have > target); bar.setAttribute('aria-valuenow', have);
      status.textContent = have === target ? '' : fmt(state.S.guests.split, { have, need: target });
      state.addons = state.addons.filter((s) => s.addonKey !== key);
      if (have > 0) state.addons.push({ addonKey: key, selectionQuantity: target, variants: sel.variants.filter((v) => v.quantity > 0) });
      next.disabled = state.addons.some((s) => s.variants.reduce((n, v) => n + v.quantity, 0) !== s.selectionQuantity);
      err.textContent = next.disabled ? fmt(state.S.guests.splitBlocked, { need: target }) : '';
      requote();
    };
    return h('fieldset', { class: 'card' }, h('legend', {}, a.name), ...a.variants.map((v, i) => h('label', {}, `${v.name}${v.price_delta_cents ? ` (+${money(v.price_delta_cents)})` : ''}`, h('input', { type: 'number', min: 0, step: 1, value: 0, onchange: (e) => { sel.variants[i].quantity = Math.floor(Number(e.target.value)); sync(); } }))), bar, status);
  });
  const next = h('button', { class: 'btn btn-primary', type: 'button', onclick: stepDetails }, 'Next');
  let timer;
  async function requote() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { state.quote = await api('/api/public/quote', { method: 'POST', body: { packageKey: state.pkg.key, guests: state.guests, addons: state.addons.length ? state.addons : undefined } }); tick(state.quote.total_cents); err.textContent = ''; next.disabled = false; }
      catch (e) { err.textContent = e.message; next.disabled = true; }
    }, 250);
  }
  view(2, h('h1', {}, state.S.guests.title), h('div', { class: 'card' }, h('label', {}, state.S.guests.adults, num('adults')), h('label', {}, state.S.guests.children, num('children'))), ...addonBlocks, err, h('p', {}, h('span', {}, `${state.S.review.total}: `), total), h('p', {}, next));
  requote();
}

// ---- 4. Details + sign in ------------------------------------------------
function stepDetails() {
  const name = h('input', { name: 'name', autocomplete: 'name', required: true, value: state.details.name ?? '' });
  const email = h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, value: state.details.email ?? '' });
  const phone = h('input', { name: 'phone', type: 'tel', autocomplete: 'tel', required: true, value: state.details.phone ?? '' });
  // Honeypot: invisible to people (off-screen, not focusable, hidden from assistive tech); bots tend to fill every field.
  const trap = h('input', { name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', style: 'position:absolute;left:-9999px;width:1px;height:1px;opacity:0' });
  const phoneErr = h('span', { class: 'field-error', id: 'phone-err' });
  phone.setAttribute('aria-describedby', 'phone-err');
  phone.addEventListener('input', () => { const ok = /^(\+|0)[\d\s()-]{7,16}$/.test(phone.value.trim()); phone.setAttribute('aria-invalid', String(!ok)); phoneErr.textContent = ok ? '' : state.S.details.phoneInvalid; });
  view(3, h('h1', {}, state.S.details.title), h('div', { class: 'card' }, h('label', {}, state.S.details.name, name), h('label', {}, state.S.details.email, email), h('label', {}, state.S.details.phone, phone, phoneErr), trap),
    busyButton(state.S.details.signIn, async () => {
      if (!name.value || !email.validity.valid || phone.getAttribute('aria-invalid') !== 'false') { phone.dispatchEvent(new Event('input')); throw new Error(state.S.details.phoneInvalid); }
      state.details = { name: name.value, email: email.value, phone: phone.value, website: trap.value };
      await signIn(name.value, email.value);
      await stepReview();
    }));
}

function lineLabel(l) {
  if (l.kind === 'package') return state.pkg.name;
  const a = state.cfg.addons.find((x) => x.key === l.key);
  const v = a?.variants.find((x) => x.key === l.variantKey);
  return `${a?.name ?? l.key}${v ? ` – ${v.name}` : ''} × ${l.quantity}`;
}

// ---- 5. Review -------------------------------------------------------------
async function stepReview() {
  const q = state.quote;
  const lines = h('table', {}, h('tbody', {}, q.lines.map((l) => h('tr', {}, h('td', {}, lineLabel(l)), h('td', {}, money(l.line_total_cents))))));
  view(4, h('h1', {}, state.S.review.title), h('div', { class: 'card' }, h('p', {}, `${state.pkg.name} · ${state.date} ${state.slot}`), lines,
    q.tax_cents && state.cfg.tax.gst_registered ? h('p', { class: 'muted' }, `${state.S.review.gst}: ${money(q.tax_cents)}`) : null,
    h('p', { class: 'price' }, `${state.S.review.total}: ${money(q.total_cents)}`),
    q.collect_on_arrival_cents ? h('p', {}, `${state.S.review.onArrival}: ${money(q.collect_on_arrival_cents)}`) : null),
    busyButton(state.S.review.payNow, async () => {
      try {
        state.hold = await api('/api/bookings', { method: 'POST', auth: true, body: { packageKey: state.pkg.key, localDate: state.date, localStart: state.slot, guests: state.guests, addons: state.addons.length ? state.addons : undefined, idempotencyKey: crypto.randomUUID(), website: state.details.website || undefined } });
      } catch (e) { if (e.code === 'SLOT_UNAVAILABLE') { toast(state.S.errors.slotTaken, { kind: 'error' }); return stepDate(); } throw e; }
      await stepPay();
    }));
}

// ---- 6. Pay ------------------------------------------------------------------
async function stepPay() {
  const { booking, expires_at, server_now } = state.hold;
  const timer = h('span', { class: 'countdown', role: 'timer' }, '');
  const body = h('div', { class: 'card' });
  view(5, h('h1', {}, state.S.pay.title), h('p', {}, `${state.S.pay.hold}: `, timer), body);
  state.countdown = createCountdown({
    expiresAt: expires_at, serverNow: server_now,
    onTick: (ms, text, { calm }) => { timer.textContent = text; timer.classList.toggle('is-urgent', !calm); },
    onAnnounce: announce,
    onExpire: () => view(5, h('h1', {}, state.S.pay.title), h('p', {}, state.S.pay.expired), h('button', { class: 'btn btn-primary', type: 'button', onclick: stepPackage }, state.S.pay.restart)),
  });
  const pay = await api(`/api/bookings/${booking.id}/pay`, { method: 'POST', auth: true });
  if (state.client.paymentsAdapter === 'fake') {
    body.replaceChildren(h('p', { class: 'muted' }, 'Test payment (no real card is charged).'), busyButton(state.S.pay.submit, async () => { await api('/api/dev/simulate-payment', { method: 'POST', auth: true, body: { bookingId: booking.id } }); stepDone(); }));
    return;
  }
  await new Promise((resolve, reject) => { if (window.Stripe) return resolve(); const s = h('script', { src: 'https://js.stripe.com/v3/' }); s.onload = resolve; s.onerror = reject; document.head.append(s); });
  const stripe = window.Stripe(state.client.stripePublishableKey);
  const elements = stripe.elements({ clientSecret: pay.clientSecret });
  const mount = h('div', { id: 'payment-element' });
  body.replaceChildren(mount, busyButton(state.S.pay.submit, async () => {
    const r = await stripe.confirmPayment({ elements, confirmParams: { return_url: `${location.origin}/app/?done=${booking.id}` }, redirect: 'if_required' });
    if (r.error) throw new Error(r.error.message);
    stepDone();
  }));
  elements.create('payment').mount(mount);
}

// ---- 7. Done -------------------------------------------------------------
async function stepDone() {
  const id = state.hold.booking.id;
  let b;
  for (let i = 0; i < 10; i += 1) { b = (await api(`/api/bookings/${id}`, { auth: true })).booking; if (b.state === 'confirmed') break; await new Promise((r) => setTimeout(r, 500)); }
  const ics = await fetch(`/api/bookings/${id}/ics`, { headers: { Authorization: `Bearer ${token()}` } }).then((r) => r.blob());
  view(6, h('div', { class: 'card', 'data-celebrate': true }, h('h1', {}, state.S.done.title), h('p', {}, `${state.S.done.ref}: `, h('strong', { id: 'ref' }, b.ref)), h('p', {}, `${state.pkg.name} · ${b.local_date} ${String(b.local_start).slice(0, 5)}`),
    h('a', { class: 'btn', href: URL.createObjectURL(ics), download: `${b.ref}.ics` }, state.S.done.calendar), ' ', h('button', { class: 'btn', type: 'button', onclick: stepMine }, state.S.done.manage)));
}

// ---- 8. My bookings ------------------------------------------------------
async function stepMine() {
  view(6, h('h1', {}, state.S.mine.title), skeleton([3, 3]));
  const { bookings } = await api('/api/bookings', { auth: true });
  view(6, h('h1', {}, state.S.mine.title), ...(bookings.length ? bookings.map((b) => {
    const out = h('p', { 'aria-live': 'polite' });
    const cancel = busyButton(state.S.mine.cancel, async () => {
      const quote = await api(`/api/bookings/${b.id}/cancel-quote`, { auth: true });
      if (!cancel.dataset.armed) { cancel.dataset.armed = '1'; out.textContent = fmt(state.S.mine.refundIs, { amount: money(quote.refundCents) }); cancel.firstChild.textContent = state.S.mine.confirmCancel; return; }
      await api(`/api/bookings/${b.id}/cancel`, { method: 'POST', auth: true }); toast('Cancelled'); stepMine();
    }, 'btn btn-danger');
    return h('article', { class: 'card' }, h('h2', {}, `${b.ref} · ${b.state}`), h('p', {}, `${b.local_date} ${String(b.local_start).slice(0, 5)}`), cancel, out);
  }) : [h('p', { class: 'muted' }, state.S.mine.empty)]));
}

// ---- Boot ----------------------------------------------------------------
async function boot() {
  const [cfg, client, defaults, theme] = await Promise.all([api('/api/public/config'), api('/api/public/client-config'), fetch('/core-web/strings.default.json').then((r) => r.json()), fetch('/theme/strings.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}))]);
  state.cfg = cfg; state.client = client;
  state.S = Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, typeof v === 'object' && !Array.isArray(v) ? { ...v, ...(theme[k] ?? {}) } : (theme[k] ?? v)]));
  const meta = await fetch('/theme/theme.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  document.body.dataset.layout = meta.layout ?? 'default';
  document.getElementById('venue-name').textContent = cfg.venue.name;
  document.title = `${state.S.package.title} · ${cfg.venue.name}`;
  const wanted = new URLSearchParams(location.search).get('package');
  if (location.hash === '#/mine') return stepMine();
  state.pkg = cfg.packages.find((p) => p.key === wanted) ?? null;
  return state.pkg ? stepDate() : stepPackage();
}
boot().catch((e) => { $flow.replaceChildren(h('p', { class: 'field-error', role: 'alert' }, e.message)); });
