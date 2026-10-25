// Headless booking controller (customer journey state machine).
//
//   package -> slot -> guests -> details -> review -> pay -> confirmed
//
// Zero HTML, zero CSS: it owns the *logic* (validation, server quotes, holds, the
// single expires_at countdown, resume after refresh, errors and retries) and emits
// events; the venue's own frontend renders however it likes. Data fields are the
// API's snake_case wire format, verbatim (docs/API.md). Method names are camelCase.
//
//   import { createClient } from '/core-web/client.js';
//   import { createBookingFlow } from '/core-web/flow.js';
//   const flow = createBookingFlow({ client: createClient({ baseUrl }), storage: localStorage, auth });
//   flow.on('state', (s) => render(s));
//   await flow.init();
//
// See docs/FRONTEND.md for the full contract and a worked example.

import { createCountdown } from './countdown.js';

export const STEPS = ['package', 'slot', 'guests', 'details', 'review', 'pay', 'confirmed'];
const STORAGE_VERSION = 1;

// ---- Pure helpers (exported so a frontend can reuse them for inline validation) ------------------

// Mirrors core/modules/customers normalisePhone (NZ default +64); a unit test keeps them in step.
export function normalisePhone(raw) {
  const compact = String(raw ?? '').replace(/[\s().-]/g, '');
  let e164 = null;
  if (/^\+\d+$/.test(compact)) e164 = compact;
  else if (/^00\d+$/.test(compact)) e164 = `+${compact.slice(2)}`;
  else if (/^0\d+$/.test(compact)) e164 = `+64${compact.slice(1)}`;
  return e164 && /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

const isInt = (n) => Number.isInteger(n) && n >= 0;
const sumVariants = (a) => a.variants.reduce((n, v) => n + v.quantity, 0);

/** True when this package is priced by named ticket types rather than guest counts. */
export const isTicketed = (pkg) => pkg?.pricing?.model === 'ticket_tiers';

/**
 * The adult/child split a ticket selection adds up to. The server derives this
 * too and its answer is authoritative; this mirror exists so a frontend can show
 * a running headcount without a round trip. Unknown keys contribute nothing.
 */
export function deriveGuestsFromTickets(pkg, { tickets = [], bundles = [] } = {}) {
  const tiers = new Map((pkg?.pricing?.tiers ?? []).map((t) => [t.key, t]));
  const bundleDefs = new Map((pkg?.pricing?.bundles ?? []).map((b) => [b.key, b]));
  let adults = 0;
  let children = 0;
  const add = (tierKey, count) => {
    const tier = tiers.get(tierKey);
    if (!tier || !count) return;
    if (tier.counts_as === 'adult') adults += count;
    else children += count;
  };
  for (const t of tickets) add(t.tier_key, t.quantity);
  for (const b of bundles) {
    const def = bundleDefs.get(b.bundle_key);
    const composition = def?.compositions?.[b.composition_index ?? 0];
    if (!composition) continue;
    for (const [tierKey, count] of Object.entries(composition)) add(tierKey, count * b.quantity);
  }
  return { adults, children, total: adults + children };
}

/** Validate one step against the current state. Returns { ok, errors: { field: message } }. */
export function validateStep(step, state) {
  const errors = {};
  const sel = state.selection;
  const pkg = state.packages.find((p) => p.key === sel.package_key) ?? null;
  if (step === 'package' && !pkg) errors.package_key = 'Choose a package.';
  if (step === 'slot') {
    if (!sel.local_date) errors.local_date = 'Choose a date.';
    else if (!sel.local_start) errors.local_start = 'Choose a time.';
  }
  if (step === 'guests' && pkg) {
    // Ticket-tier packages are chosen as tickets; the headcount is derived from
    // them, so there are no guest steppers to validate.
    const ticketed = isTicketed(pkg);
    const derived = ticketed ? deriveGuestsFromTickets(pkg, sel) : null;
    if (ticketed) {
      if (derived.total === 0) errors.tickets = 'Choose at least one ticket.';
      else if (derived.total < pkg.guests.min) errors.tickets = `At least ${pkg.guests.min} player${pkg.guests.min === 1 ? '' : 's'} required.`;
      else if (derived.total > pkg.guests.max) errors.tickets = `At most ${pkg.guests.max} players per booking.`;
    } else {
      const { adults, children } = sel.guests;
      if (!isInt(adults) || !isInt(children)) errors.guests = 'Guest numbers must be whole numbers.';
      else if (adults + children < pkg.guests.min) errors.guests = `At least ${pkg.guests.min} guest${pkg.guests.min === 1 ? '' : 's'} required.`;
      else if (adults + children > pkg.guests.max) errors.guests = `At most ${pkg.guests.max} guests allowed.`;
    }
    const total = ticketed ? derived.total : (sel.guests.adults || 0) + (sel.guests.children || 0);
    for (const a of sel.addons) {
      const def = state.config?.addons?.find((x) => x.key === a.addon_key);
      if (def?.selection === 'split_across_variants' && sumVariants(a) !== (a.selection_quantity ?? total)) errors[`addon:${a.addon_key}`] = `Choose exactly ${a.selection_quantity ?? total} (you have ${sumVariants(a)}).`;
    }
    if (pkg.requires_food_choice && sel.addons.length === 0) errors.addons = 'A food choice is required.';
  }
  if (step === 'details') {
    const c = state.customer;
    if (!c.name.trim()) errors.name = 'Enter your name.';
    if (!normalisePhone(c.phone)) errors.phone = 'Enter a valid mobile number.';
    if (c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) errors.email = 'That email address does not look right.';
  }
  if (step === 'review') {
    if (!state.quote) errors.quote = state.quote_error?.message ?? 'The price is not ready yet.';
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

// ---- The controller ------------------------------------------------------------------------------

export function createBookingFlow({
  client,
  storage = null, // anything with getItem/setItem/removeItem (localStorage, sessionStorage, a Map wrapper)
  storageKey = 'booking-flow',
  auth = null, // { signIn(): Promise<idToken string>, signOut?(): Promise<void> }, the venue's choice (Firebase etc.)
  now = () => Date.now(),
  quoteDebounceMs = 250,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setTick = setInterval,
  clearTick = clearInterval,
} = {}) {
  if (!client) throw new Error('createBookingFlow needs a client (createClient from client.js)');

  const listeners = new Map();
  let s = freshState();
  let countdown = null;
  let quoteTimer = null;
  let quoteSeq = 0;
  let availSeq = 0;
  let idemKey = null;
  let lastRetry = null;
  let destroyed = false;

  function freshState() {
    return {
      step: 'package', busy: null, ready: false,
      config: null, packages: [],
      selection: { package_key: null, local_date: null, local_start: null, guests: { adults: 1, children: 0 }, tickets: [], bundles: [], addons: [], notes: '', dietary_notes: '' },
      availability: { month: null, days: [], date: null, slots: [], loading: false },
      quote: null, quote_error: null,
      customer: { name: '', phone: '', email: '' }, signed_in: false,
      hold: null, countdown: { remaining_ms: null, text: null, calm: true }, expired: false,
      payment: null, payment_pending: false,
      booking: null, errors: {}, error: null,
    };
  }

  // -- events ------------------------------------------------------------------------------------
  function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event)?.delete(fn);
  }
  function emit(event, payload) {
    for (const fn of [...(listeners.get(event) ?? [])]) {
      try { fn(payload); } catch (err) { setTimer(() => { throw err; }, 0); } // a UI bug must never break the flow
    }
  }
  function changed(event = null, payload = undefined) {
    persist();
    if (event) emit(event, payload);
    emit('state', getState());
  }
  const getState = () => clone(s);

  // -- persistence (resume after refresh) --------------------------------------------------------
  function persist() {
    if (!storage || destroyed) return;
    try {
      if (s.step === 'confirmed') { storage.removeItem(storageKey); return; }
      storage.setItem(storageKey, JSON.stringify({ v: STORAGE_VERSION, step: s.step, selection: s.selection, customer: s.customer, booking_id: s.hold?.booking?.id ?? null, idempotency_key: idemKey }));
    } catch { /* storage may be unavailable (private mode); the flow still works */ }
  }
  function readSaved() {
    if (!storage) return null;
    try {
      const saved = JSON.parse(storage.getItem(storageKey) ?? 'null');
      return saved?.v === STORAGE_VERSION ? saved : null;
    } catch { return null; }
  }

  // -- error handling / busy guard ---------------------------------------------------------------
  function fail(err, context) {
    const e = { code: err?.code ?? 'UNKNOWN', message: err?.message ?? 'Something went wrong', request_id: err?.requestId ?? null, retryable: Boolean(err?.retryable), details: err?.details ?? null, context };
    s.error = e;
    s.busy = null;
    changed('error', e);
    return e;
  }
  async function run(label, fn, { retryable = true } = {}) {
    if (s.busy) return undefined; // double-submit guard: one action at a time
    s.busy = label;
    s.error = null;
    changed();
    lastRetry = retryable ? () => run(label, fn, { retryable }) : null;
    try {
      const result = await fn();
      s.busy = null;
      changed();
      return result;
    } catch (err) {
      fail(err, label);
      return undefined;
    }
  }
  const retry = () => (lastRetry ? lastRetry() : undefined);

  // -- step control ------------------------------------------------------------------------------
  function setStep(step) {
    s.step = step;
    changed('step', step);
  }
  function check(step) {
    const v = validateStep(step, s);
    s.errors = v.errors;
    if (!v.ok) emit('validation', { step, errors: v.errors });
    return v.ok;
  }

  // -- setup -------------------------------------------------------------------------------------
  async function init({ package_key = null } = {}) {
    // Read the saved journey BEFORE anything calls changed(): changed() persists,
    // and persisting the fresh empty state would overwrite the very blob we are
    // about to resume from (losing the hold id and the customer's selections).
    const saved = readSaved();
    await run('init', async () => {
      const [config, pk] = await Promise.all([client.getConfig(), client.getPackages()]);
      s.config = config;
      s.packages = pk.packages;
      s.ready = true;
      changed('ready');
      if (saved) await resume(saved);
      if (package_key && !s.selection.package_key && s.packages.some((p) => p.key === package_key)) await selectPackage(package_key, { _inRun: true });
    });
    return getState();
  }

  async function resume(saved) {
    s.selection = { ...s.selection, ...saved.selection };
    s.customer = { ...s.customer, ...saved.customer };
    idemKey = saved.idempotency_key ?? null;
    if (STEPS.indexOf(saved.step) < STEPS.indexOf('pay')) { s.step = saved.step; changed(); }
    if (!saved.booking_id) return;
    try {
      const { booking, expires_at, server_now } = await client.getBooking(saved.booking_id);
      s.signed_in = true;
      if (booking.state === 'confirmed' || booking.payment_status === 'paid') { s.booking = booking; s.step = 'confirmed'; changed('confirmed', booking); return; }
      if (booking.state === 'held' && expires_at) {
        s.hold = { booking, expires_at, server_now };
        startCountdown();
        s.step = 'pay';
        await preparePayment();
        emit('resumed', { booking });
        return;
      }
      s.step = 'review';
      emit('resume-failed', { reason: booking.state });
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) { s.signed_in = false; s.step = 'details'; emit('resume-failed', { reason: 'sign-in-required' }); }
      else if (err?.status === 404) emit('resume-failed', { reason: 'not-found' });
      else throw err;
    }
  }

  // -- selection ---------------------------------------------------------------------------------
  function resetPaymentArtifacts() { idemKey = null; }

  async function selectPackage(key, { advance = true, _inRun = false } = {}) {
    const exec = async () => {
      const pkg = s.packages.find((p) => p.key === key);
      if (!pkg) throw Object.assign(new Error('Unknown package'), { code: 'VALIDATION_ERROR' });
      s.selection = { ...s.selection, package_key: key, local_date: null, local_start: null, guests: { adults: pkg.guests.min, children: 0 }, tickets: [], bundles: [], addons: [] };
      s.availability = { month: null, days: [], date: null, slots: [], loading: false };
      s.quote = null; s.quote_error = null; s.errors = {};
      resetPaymentArtifacts();
      if (advance) { s.step = 'slot'; changed('step', 'slot'); } else changed();
      await loadMonth(currentMonth(), { _inRun: true });
    };
    return _inRun ? exec() : run('selectPackage', exec);
  }

  const currentMonth = () => (s.availability.month ?? new Date(now()).toISOString().slice(0, 7));

  async function loadMonth(month, { _inRun = false } = {}) {
    const exec = async () => {
      if (!s.selection.package_key) return;
      const seq = ++availSeq;
      s.availability = { ...s.availability, month, loading: true };
      changed();
      const r = await client.getAvailability({ package_key: s.selection.package_key, month, guests: guestTotal() });
      if (seq !== availSeq) return; // a newer request superseded this one
      s.availability = { ...s.availability, month, days: r.days, loading: false };
      changed('availability');
    };
    return _inRun ? exec() : run('loadMonth', exec);
  }

  async function selectDate(date) {
    return run('selectDate', async () => {
      const seq = ++availSeq;
      s.selection = { ...s.selection, local_date: date, local_start: null };
      s.availability = { ...s.availability, date, slots: [], loading: true };
      changed();
      const r = await client.getAvailability({ package_key: s.selection.package_key, date, guests: guestTotal() });
      if (seq !== availSeq) return;
      s.availability = { ...s.availability, slots: r.slots, loading: false };
      changed('availability');
    });
  }

  function selectSlot(local_start) {
    if (!s.availability.slots.some((x) => x.local_start === local_start)) { s.errors = { local_start: 'That time is no longer available.' }; changed('validation', { step: 'slot', errors: s.errors }); return false; }
    s.selection = { ...s.selection, local_start };
    s.errors = {};
    resetPaymentArtifacts();
    changed('selection');
    return true;
  }

  const currentPackage = () => s.packages.find((p) => p.key === s.selection.package_key) ?? null;

  const guestTotal = () => {
    const pkg = currentPackage();
    if (isTicketed(pkg)) return Math.max(1, deriveGuestsFromTickets(pkg, s.selection).total);
    return Math.max(1, (s.selection.guests.adults || 0) + (s.selection.guests.children || 0));
  };

  function setGuests({ adults = s.selection.guests.adults, children = s.selection.guests.children }) {
    s.selection = { ...s.selection, guests: { adults, children } };
    resetPaymentArtifacts();
    changed('selection');
    scheduleQuote();
  }

  /**
   * Set the ticket selection for a `ticket_tiers` package.
   * tickets: [{ tier_key, quantity }], bundles: [{ bundle_key, composition_index?, quantity }].
   * Zero and negative quantities are dropped so the wire payload stays clean.
   */
  function setTickets({ tickets = s.selection.tickets, bundles = s.selection.bundles } = {}) {
    s.selection = {
      ...s.selection,
      tickets: (tickets ?? []).filter((t) => t.quantity > 0),
      bundles: (bundles ?? []).filter((b) => b.quantity > 0),
    };
    resetPaymentArtifacts();
    changed('selection');
    scheduleQuote();
  }

  /** Set (or with an empty list, clear) one add-on's variant quantities. */
  function setAddon(addon_key, variants, selection_quantity) {
    const others = s.selection.addons.filter((a) => a.addon_key !== addon_key);
    const kept = (variants ?? []).filter((v) => v.quantity > 0);
    const entry = kept.length ? { addon_key, ...(selection_quantity !== undefined ? { selection_quantity } : {}), variants: kept } : null;
    s.selection = { ...s.selection, addons: entry ? [...others, entry] : others };
    resetPaymentArtifacts();
    changed('selection');
    scheduleQuote();
  }

  function setNotes({ notes = s.selection.notes, dietary_notes = s.selection.dietary_notes } = {}) {
    s.selection = { ...s.selection, notes, dietary_notes };
    changed('selection');
  }

  function setCustomer(patch) {
    s.customer = { ...s.customer, ...patch };
    changed('customer');
  }

  // What identifies "how many, of what" for the current package: ticket lines
  // for a ticket_tiers package, guest counts for every other model. Sending only
  // the relevant one keeps the server from having to reconcile two answers.
  function pricingPayload() {
    const sel = s.selection;
    if (!isTicketed(currentPackage())) return { guests: sel.guests };
    return {
      tickets: sel.tickets.length ? sel.tickets : undefined,
      bundles: sel.bundles.length ? sel.bundles : undefined,
    };
  }

  // -- quote (server-priced, debounced, stale responses dropped) ---------------------------------
  function scheduleQuote(immediate = false) {
    clearTimer(quoteTimer);
    if (!s.selection.package_key) return undefined;
    if (immediate) return refreshQuote();
    quoteTimer = setTimer(() => { refreshQuote(); }, quoteDebounceMs);
    return undefined;
  }

  async function refreshQuote() {
    const g = validateStep('guests', s);
    if (!g.ok) { s.quote = null; s.quote_error = { code: 'VALIDATION_ERROR', message: Object.values(g.errors)[0] }; changed('quote', null); return null; }
    const seq = ++quoteSeq;
    try {
      const q = await client.quote({ package_key: s.selection.package_key, ...pricingPayload(), addons: s.selection.addons.length ? s.selection.addons : undefined });
      if (seq !== quoteSeq) return null;
      s.quote = q; s.quote_error = null;
      changed('quote', q);
      return q;
    } catch (err) {
      if (seq !== quoteSeq) return null;
      s.quote = null; s.quote_error = { code: err.code, message: err.message };
      changed('quote', null);
      return null;
    }
  }

  // -- authentication (the venue chooses the provider) ------------------------------------------
  async function setToken(token) {
    client.setToken(token);
    s.signed_in = Boolean(token);
    if (token) {
      try {
        const me = await client.me();
        s.customer = { name: s.customer.name || me.name || '', phone: s.customer.phone || me.phone || '', email: s.customer.email || me.email || '' };
      } catch { /* a profile is a convenience, not a requirement */ }
    }
    changed('auth', s.signed_in);
  }

  async function signIn() {
    return run('signIn', async () => {
      if (!auth?.signIn) throw Object.assign(new Error('No sign-in method is configured'), { code: 'UNAUTHORIZED' });
      await setToken(await auth.signIn());
    });
  }

  async function signOut() {
    await auth?.signOut?.();
    await setToken(null);
    s.hold = null; stopCountdown();
    changed();
  }

  // -- navigation --------------------------------------------------------------------------------
  async function next() {
    const step = s.step;
    if (s.busy) return false;
    if (step === 'confirmed' || step === 'pay') return false;
    if (!check(step)) { changed(); return false; }
    if (step === 'package') { setStep('slot'); await loadMonth(currentMonth()); return true; }
    if (step === 'slot') { setStep('guests'); scheduleQuote(true); return true; }
    if (step === 'guests') { setStep('details'); return true; }
    if (step === 'details') {
      if (!s.signed_in) { await signIn(); if (!s.signed_in) return false; }
      await refreshQuote();
      if (!check('review')) { changed(); return false; }
      idemKey ??= uuid();
      setStep('review');
      return true;
    }
    if (step === 'review') return startPayment();
    return false;
  }

  function back() {
    if (s.busy) return false;
    const i = STEPS.indexOf(s.step);
    if (i <= 0 || s.step === 'confirmed') return false;
    s.errors = {};
    setStep(STEPS[i - 1]);
    return true;
  }

  // -- hold + payment ----------------------------------------------------------------------------
  async function startPayment() {
    const ok = await run('startPayment', async () => {
      idemKey ??= uuid();
      persist();
      const sel = s.selection;
      const r = await client.hold({
        package_key: sel.package_key, local_date: sel.local_date, local_start: sel.local_start, ...pricingPayload(),
        addons: sel.addons.length ? sel.addons : undefined, notes: sel.notes || undefined, dietary_notes: sel.dietary_notes || undefined,
        customer: { name: s.customer.name.trim(), phone: s.customer.phone.trim(), ...(s.customer.email ? { email: s.customer.email } : {}) },
        idempotency_key: idemKey,
      });
      s.hold = { booking: r.booking, expires_at: r.expires_at, server_now: r.server_now };
      s.expired = false;
      startCountdown();
      emit('hold', s.hold);
      await preparePayment();
      s.step = 'pay';
      changed('step', 'pay');
      return true;
    });
    // A slot taken between review and hold: send the customer back to pick another, with fresh availability.
    if (s.error?.code === 'SLOT_UNAVAILABLE') {
      s.selection = { ...s.selection, local_start: null };
      resetPaymentArtifacts();
      s.step = 'slot';
      changed('slot-unavailable', s.error);
      await selectDate(s.selection.local_date);
      s.errors = { local_start: 'That time was just taken. Please choose another.' };
      changed();
      return false;
    }
    return ok === true && !s.error;
  }

  async function preparePayment() {
    const p = await client.pay(s.hold.booking.id);
    s.payment = p;
    changed('payment-ready', p);
    return p;
  }

  /**
   * Call after the payment provider's own confirmation (e.g. Stripe confirmPayment) reports success.
   * The booking is confirmed by a webhook; this waits for that and moves to 'confirmed'.
   */
  async function completePayment({ timeoutMs = 30_000 } = {}) {
    return run('completePayment', async () => {
      const booking = await client.confirm(s.hold.booking.id, { timeoutMs });
      if (booking.state === 'confirmed' || booking.payment_status === 'paid') {
        s.booking = booking; s.payment_pending = false; stopCountdown();
        s.step = 'confirmed';
        changed('confirmed', booking);
        return;
      }
      if (booking.state === 'held') { s.payment_pending = true; changed('payment-pending', booking); return; }
      handleExpired(); // cancelled/expired while paying: the server's refund path handles any money
    });
  }

  /** Tell the flow the provider declined the payment (the hold stays; the customer may retry). */
  function paymentFailed(message) {
    s.error = { code: 'PAYMENT_DECLINED', message: message ?? 'The payment was not completed.', request_id: null, retryable: true, details: null, context: 'payment' };
    changed('payment-error', s.error);
  }

  async function abandon() {
    return run('abandon', async () => {
      if (s.hold?.booking?.id) await client.abandon(s.hold.booking.id);
      stopCountdown();
      s.hold = null; s.payment = null; s.expired = false;
      resetPaymentArtifacts();
      s.step = 'review';
      changed('abandoned');
    });
  }

  // -- countdown (the ONE timer: expires_at + server_now, skew-corrected) ------------------------
  function startCountdown() {
    stopCountdown();
    countdown = createCountdown({
      expiresAt: s.hold.expires_at, serverNow: s.hold.server_now, now,
      setTimer: setTick, clearTimer: clearTick,
      onTick: (ms, text, { calm }) => { s.countdown = { remaining_ms: ms, text, calm }; emit('tick', s.countdown); emit('state', getState()); },
      onAnnounce: (message) => emit('announce', message),
      onExpire: () => handleExpired(),
    });
  }
  function stopCountdown() { countdown?.stop(); countdown = null; }
  function handleExpired() {
    stopCountdown();
    s.expired = true; s.payment = null;
    resetPaymentArtifacts();
    changed('expired', { selection: clone(s.selection) });
  }

  /** After expiry (or abandon): start again with the same selections and a fresh hold. */
  async function restart({ keepSelection = true } = {}) {
    stopCountdown();
    const keep = s.selection; const cust = s.customer; const cfg = { config: s.config, packages: s.packages, ready: s.ready, signed_in: s.signed_in };
    s = { ...freshState(), ...cfg };
    resetPaymentArtifacts();
    if (keepSelection) {
      s.selection = keep; s.customer = cust; s.step = 'review';
      changed('restarted');
      await refreshQuote();
      idemKey = uuid();
    } else changed('restarted');
    return getState();
  }

  function destroy() { destroyed = true; stopCountdown(); clearTimer(quoteTimer); listeners.clear(); }

  return {
    STEPS, on, getState, init, retry, destroy,
    selectPackage, loadMonth, selectDate, selectSlot, setGuests, setTickets, setAddon, setNotes, setCustomer,
    /** The headcount the current ticket selection adds up to (ticket_tiers only). */
    derivedGuests: () => deriveGuestsFromTickets(currentPackage(), s.selection),
    refreshQuote: () => scheduleQuote(true),
    setToken, signIn, signOut,
    next, back, validate: (step = s.step) => { const v = validateStep(step, s); s.errors = v.errors; changed(); return v; },
    startPayment, completePayment, paymentFailed, abandon, restart,
  };
}
