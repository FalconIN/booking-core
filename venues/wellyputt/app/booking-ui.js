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

// ---- step model ---------------------------------------------------------
// Our own order; each maps onto the core controller's own step names only for
// validation purposes.
const STEPS = [
  { id: 'what', n: 1, title: 'What are you booking?' },
  { id: 'who', n: 2, title: "Who's coming?" },
  { id: 'when', n: 3, title: 'Date & time' },
  { id: 'extras', n: 4, title: 'Add extras' },
  { id: 'details', n: 5, title: 'Your details' },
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

const pkgOf = (s) => s.packages.find((p) => p.key === s.selection.package_key) ?? null;
const isGroup = (s) => {
  const p = pkgOf(s);
  return p ? !isTicketed(p) : false;
};
const stepsFor = (s) => STEPS.filter((st) => (st.id === 'extras' ? (pkgOf(s)?.addons?.length ?? 0) > 0 : true));

// A short human blurb per package, from facts the venue publishes.
const BLURB = {
  round: 'Walk the course, 60–90 min',
  birthday: 'Any age, reserve a table',
  company_outing: 'From 5 to 50 players',
  private_session: 'The whole venue to yourselves',
};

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
      el('button', { class: 'change', type: 'button', onclick: () => { ui.open = def.id; render(); } }, 'Change')
    ),
    el('div', { class: 'gift-step__body' }, body)
  );
  return card;
}

function continueBtn(label, enabled, onClick) {
  return el('button', { class: 'btn btn--primary mt-m', type: 'button', disabled: !enabled, onclick: onClick }, label);
}

function advance(s, from) {
  ui.done.add(from);
  const order = stepsFor(s).map((x) => x.id);
  const next = order[order.indexOf(from) + 1];
  ui.open = next ?? from;
  render();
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
      el('button', { type: 'button', 'aria-label': `One fewer ${label}`, disabled: qty <= 0, onclick: () => onChange(qty - 1) }, '−'),
      el('span', { class: 'qty', text: String(qty), 'aria-live': 'polite' }),
      el('button', { type: 'button', 'aria-label': `One more ${label}`, disabled: qty >= max, onclick: () => onChange(qty + 1) }, '+')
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
        const parts = Object.entries(composition)
          .map(([tk, n]) => `${n} × ${pkg.pricing.tiers.find((t) => t.key === tk)?.name ?? tk}`)
          .join(' + ');
        const q = bundleQty(bundle.key, ci);
        const perBundle = Object.values(composition).reduce((a, b) => a + b, 0);
        body.push(
          ticketRow(s, {
            key: `${bundle.key}-${ci}`,
            label: `${bundle.name} (${parts})`,
            price: bundle.price_cents,
            qty: q,
            max: q + Math.floor(room / perBundle),
            onChange: (v) => setBundle(bundle.key, ci, v),
          })
        );
      });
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
  if (!v.ok) body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, Object.values(v.errors)[0]));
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

  if (s.availability.loading) body.push(el('p', { class: 'muted', text: 'Checking times…' }));
  else if (s.selection.local_date && s.availability.slots.length === 0) {
    body.push(el('p', { class: 'callout' }, el('div', {}, 'Nothing free that day for this many players. Try another date, or fewer players.')));
  } else if (s.availability.slots.length) {
    const grid = el('div', { class: 'slot-grid' });
    for (const slot of s.availability.slots) {
      grid.append(
        el('button', {
          class: `slot ${s.selection.local_start === slot.local_start ? 'is-sel' : ''}`,
          type: 'button',
          text: slot.local_start,
          onclick: () => { flow.selectSlot(slot.local_start); render(); },
        })
      );
    }
    body.push(grid);
  }

  if (s.errors.local_start) body.push(el('p', { class: 'notice', style: 'border-color:var(--lime)' }, s.errors.local_start));
  body.push(continueBtn('Continue', Boolean(s.selection.local_start), () => advance(s, 'when')));

  const when = s.selection.local_date && s.selection.local_start ? `${s.selection.local_date} at ${s.selection.local_start}` : '';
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
      s.busy ? 'Working…' : isGroup(s) ? 'Continue to deposit' : 'Pay & confirm'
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
}

function payView(s) {
  const body = [];
  body.push(el('h3', { style: 'font-size:1.1rem', text: 'Payment' }));
  if (s.countdown.text) {
    body.push(el('p', { class: s.countdown.calm ? 'muted' : 'notice', text: `Your slot is held for ${s.countdown.text}.` }));
  }
  if (s.expired) {
    body.push(el('p', { class: 'callout' }, el('div', {}, 'Your hold expired. Nothing was charged.')));
    body.push(el('button', { class: 'btn btn--primary mt-m', type: 'button', onclick: async () => { await flow.restart({ keepSelection: true }); ui.open = 'when'; render(); } }, 'Start again'));
    return body;
  }
  body.push(el('p', { class: 'muted mt-s', text: `Amount due now: ${money(s.payment?.amount_cents ?? s.quote?.charge_now_cents ?? 0)}` }));

  if (clientConfig.payments_adapter === 'fake') {
    body.push(
      el('div', { class: 'notice mt-s' }, 'Demo mode: no real payment processor is configured, so this button stands in for the card form and completes the booking the way a real payment webhook would.')
    );
    body.push(
      el('button', { class: 'btn btn--primary btn--block mt-m', type: 'button', disabled: ui.paying, onclick: demoPay }, ui.paying ? 'Confirming…' : 'Pay (demo)')
    );
  } else {
    body.push(el('div', { id: 'payment-element', class: 'mt-s' }));
    body.push(el('div', { class: 'notice mt-s' }, 'Card payment has not been exercised against a live processor yet.'));
  }
  body.push(el('button', { class: 'btn btn--ghost btn--sm mt-s', type: 'button', onclick: async () => { await flow.abandon(); ui.open = 'when'; render(); } }, 'Release my slot'));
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
  const when = s.selection.local_date ? `${s.selection.local_date}${s.selection.local_start ? ` at ${s.selection.local_start}` : ''}` : 'Not set';
  const extras = s.selection.addons.map((a) => s.config?.addons?.find((x) => x.key === a.addon_key)?.name).filter(Boolean);
  const total = s.quote?.total_cents ?? 0;

  const dl = el('dl', { style: 'margin-top:14px' });
  const row = (k, v) => { dl.append(el('dt', { text: k }), el('dd', { text: v })); };
  row('Booking', pkg?.name ?? 'Not chosen yet');
  row('Who', who);
  row('When', when);
  row('Extras', extras.length ? extras.join(', ') : 'None');

  const content = el(
    'div',
    { class: 'gift-summary__content' },
    el('h3', { style: 'font-size:1.1rem', text: 'Your booking' }),
    dl,
    el('div', { class: 'total', style: 'display:flex;justify-content:space-between' }, el('span', { text: 'Total' }), el('span', { text: money(total) })),
    s.quote?.tax_cents ? el('p', { class: 'muted', style: 'font-size:0.78rem;margin-top:8px', text: `Includes GST of ${money(s.quote.tax_cents)}` }) : el('p', { class: 'muted', style: 'font-size:0.78rem;margin-top:8px', text: 'Prices are GST-inclusive.' }),
    el('p', { class: 'muted', style: 'font-size:0.76rem;margin-top:8px', text: isGroup(s) ? 'Full payment for rounds; a deposit for group bookings.' : 'Full payment is taken now.' }),
    s.quote_error ? el('p', { class: 'notice mt-s' }, s.quote_error.message) : null
  );

  const bar = el('button', { class: 'gift-summary__bar', type: 'button', 'aria-expanded': 'false', onclick: (e) => {
    const open = $('#summary').classList.toggle('expanded');
    e.currentTarget.setAttribute('aria-expanded', open ? 'true' : 'false');
  } }, el('span', { text: `Your booking · ${money(total)}` }), el('span', { class: 'chev', text: '▾' }));

  return [bar, content];
}

// ---- confirmed ----------------------------------------------------------
function confirmedView(s) {
  const b = s.booking;
  const dl = el('dl');
  const row = (k, v) => { dl.append(el('dt', { text: k }), el('dd', { text: v })); };
  row('Reference', b.ref);
  row('When', `${b.local_date} at ${b.local_start}`);
  row('Players', String(b.guests.total));
  row('Paid', money(b.paid_cents));
  return [
    el('span', { class: 'tick', text: '✓' }),
    el('h2', { class: 'h-lg', text: "You're booked!" }),
    el('p', { class: 'lead mt-s center', style: 'margin-inline:auto', text: `Quote ${b.ref} if you need to get in touch. A confirmation email is on its way.` }),
    dl,
    el(
      'div',
      { class: 'flex-cta', style: 'justify-content:center' },
      el('a', { class: 'btn btn--primary', href: '/the-course.html' }, 'See the course'),
      el('a', { class: 'btn btn--ghost', href: '/' }, 'Back to home')
    ),
  ];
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
    steps.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
    summary.replaceChildren();
    return;
  }

  if (s.step === 'pay') {
    steps.replaceChildren(el('div', { class: 'gift-step is-open' }, el('div', { class: 'gift-step__body' }, payView(s))));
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
  steps.replaceChildren(...nodes);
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
  flow.on('slot-unavailable', () => { ui.open = 'when'; });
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
