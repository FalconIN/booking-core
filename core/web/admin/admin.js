// Admin SPA: no build step, no inline script (CSP), DOM built with
// textContent only so customer-supplied text can never become markup.
// Auth: a bearer token held in sessionStorage. Production sign-in (Firebase)
// plugs in by setting window.ADMIN_GET_TOKEN before this module loads.

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const money = (c) => `$${((c ?? 0) / 100).toFixed(2)}`;
const hashQuery = () => new URLSearchParams(location.hash.split('?')[1] ?? '');

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) { if (v) n.addEventListener(k.slice(2), v); }
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return n;
}

const getToken = () => (window.ADMIN_GET_TOKEN ? window.ADMIN_GET_TOKEN() : sessionStorage.getItem('adminToken'));

async function api(path, { method = 'GET', body, raw } = {}) {
  const res = await fetch(`/api/admin${path}`, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw && res.ok) return res;
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  return data;
}

function table(columns, rows, onSort) {
  return el('div', { class: 'tablewrap' }, el('table', {},
    el('thead', {}, el('tr', {}, columns.map((c) => el('th', { scope: 'col', onclick: c.sort && onSort ? () => onSort(c.sort) : null }, c.label)))),
    el('tbody', {}, rows.map((r) => el('tr', {}, columns.map((c) => el('td', {}, c.render ? c.render(r) : r[c.key])))))));
}

const fail = (e) => el('p', { class: 'err', role: 'alert' }, e.message);
const field = (label, input) => el('label', {}, label, input);
const show = (...nodes) => $app.replaceChildren(...nodes);
const download = (blob, name) => el('a', { href: URL.createObjectURL(blob), download: name }).click();

// Two-step confirm (first press arms, second runs) plus a required reason for
// destructive actions. Not window.confirm: dialogs block automation and are
// easy to dismiss by reflex on a touch screen.
function actionForm({ label, danger, needsReason = true, fields = [], run }) {
  const msg = el('span');
  const reason = needsReason ? el('input', { name: 'reason', required: true, placeholder: 'Reason' }) : null;
  const extras = fields.map((f) => el('input', { name: f.name, placeholder: f.placeholder, type: f.type ?? 'text', required: f.required ?? false, step: f.type === 'number' ? '0.01' : null }));
  const btn = el('button', { class: danger ? 'danger' : '', type: 'submit' }, label);
  const form = el('form', { class: 'filters', onsubmit: async (e) => {
    e.preventDefault();
    if (!form.dataset.armed) { form.dataset.armed = '1'; btn.textContent = `Confirm: ${label}`; return; }
    try { msg.textContent = ''; await run(Object.fromEntries(new FormData(form))); } catch (err) { msg.className = 'err'; msg.textContent = err.message; form.dataset.armed = ''; btn.textContent = label; }
  } }, reason, extras, btn, msg);
  return form;
}

const views = {
  async today() {
    const d = await api('/today');
    show(el('h1', {}, `Today · ${d.today}`),
      el('div', { class: 'stats' }, [['Bookings', d.bookingsToday], ['Guests expected', d.guestsExpected], ['Revenue today', money(d.revenueToday)]].map(([l, v]) => el('div', { class: 'card stat' }, el('b', {}, v), l))),
      el('h2', {}, 'Capacity by slot'), d.slots.length ? table([{ label: 'Slot', key: 'localStart' }, { label: 'Bookings', key: 'bookings' }, { label: 'Guests', key: 'guests' }], d.slots) : el('p', { class: 'muted' }, 'No bookings today.'),
      el('h2', {}, 'Next 7 days'), d.next7Days.length ? table([{ label: 'Date', key: 'local_date' }, { label: 'Bookings', key: 'bookings' }, { label: 'Guests', key: 'guests' }], d.next7Days) : el('p', { class: 'muted' }, 'Nothing booked.'),
      el('h2', {}, 'Needs attention'), table([{ label: 'Ref', render: (r) => el('a', { href: `#/booking/${r.id}` }, r.ref) }, { label: 'State', key: 'state' }, { label: 'Payment', key: 'payment_status' }, { label: 'Date', key: 'local_date' }], d.needsAttention));
  },

  async bookings() {
    const q = hashQuery();
    const go = () => { location.hash = `#/bookings?${q}`; };
    const set = (k, v) => { if (v) q.set(k, v); else q.delete(k); q.delete('offset'); go(); };
    const input = (name, label, type = 'text') => field(label, el('input', { name, type, value: q.get(name) ?? '', onchange: (e) => set(name, e.target.value) }));
    const data = await api(`/bookings?${q}`);
    const offset = Number(q.get('offset') ?? 0);
    const csv = async () => { const r = await api(`/bookings?${new URLSearchParams([...q, ['format', 'csv']])}`, { raw: true }); download(await r.blob(), 'bookings.csv'); };
    const filters = el('form', { class: 'filters', onsubmit: (e) => e.preventDefault() },
      input('search', 'Search name, email, phone, ref'), input('state', 'State'), input('paymentStatus', 'Payment'), input('packageKey', 'Package'), input('source', 'Source'), input('fromDate', 'From', 'date'), input('toDate', 'To', 'date'),
      el('button', { type: 'button', onclick: csv }, 'Export CSV'), el('a', { class: 'btn primary', href: '#/new' }, 'New booking'));
    const sortBy = (col) => { const asc = q.get('sort') === col && q.get('dir') !== 'asc'; q.set('sort', col); q.set('dir', asc ? 'asc' : 'desc'); go(); };
    show(el('h1', {}, 'Bookings'), filters, table([
      { label: 'Ref', sort: 'ref', render: (r) => el('a', { href: `#/booking/${r.id}` }, r.ref) },
      { label: 'Date', sort: 'local_date', render: (r) => `${r.local_date} ${String(r.local_start).slice(0, 5)}` },
      { label: 'Package', key: 'package_key' }, { label: 'State', sort: 'state', render: (r) => el('span', { class: 'pill' }, r.state) },
      { label: 'Payment', sort: 'payment_status', key: 'payment_status' }, { label: 'Guests', sort: 'guests_total', key: 'guests_total' },
      { label: 'Total', sort: 'total_cents', render: (r) => money(r.total_cents) }, { label: 'Source', key: 'source' }], data.bookings, sortBy),
      el('div', { class: 'actions' },
        el('button', { disabled: offset === 0, onclick: () => { q.set('offset', Math.max(0, offset - 50)); go(); } }, 'Previous'),
        el('button', { disabled: data.bookings.length < 50, onclick: () => { q.set('offset', offset + 50); go(); } }, 'Next')));
  },

  async booking(id) {
    const d = await api(`/bookings/${id}`);
    const b = d.booking;
    const post = (path, body) => api(`/bookings/${id}/${path}`, { method: 'POST', body }).then(route);
    const rows = [['Ref', b.ref], ['State', b.state], ['Payment', b.payment_status], ['Package', b.package_key], ['When', `${b.local_date} ${String(b.local_start).slice(0, 5)} (${b.duration_min} min)`],
      ['Guests', `${b.guests_total} (${b.guests_children} children)`], ['Total', money(b.total_cents)], ['Paid', money(b.paid_cents)], ['Refunded', money(b.refunded_cents)], ['Source', b.source], ['Notes', b.notes], ['Dietary', b.dietary_notes]];
    const noteForm = el('form', { class: 'filters', onsubmit: async (e) => { e.preventDefault(); try { await post('note', { note: e.target.note.value }); } catch (err) { e.target.append(fail(err)); } } }, el('input', { name: 'note', required: true, placeholder: 'Add note' }), el('button', {}, 'Add note'));
    show(el('p', {}, el('a', { href: '#/bookings' }, '← Bookings')), el('h1', {}, `Booking ${b.ref}`),
      el('div', { class: 'card' }, table([{ label: 'Field', key: 0 }, { label: 'Value', key: 1 }], rows.filter((r) => r[1] != null && r[1] !== '').map((r) => ({ 0: r[0], 1: r[1] })))),
      el('h2', {}, 'Actions'), noteForm,
      el('div', { class: 'actions' }, el('button', { onclick: () => post('resend-confirmation') }, 'Resend confirmation'), el('button', { onclick: () => post('complete') }, 'Mark complete'), el('button', { onclick: () => post('no-show') }, 'Mark no-show')),
      actionForm({ label: 'Record manual payment', needsReason: false, fields: [{ name: 'amount', placeholder: 'Amount ($)', type: 'number', required: true }, { name: 'method', placeholder: 'cash | eftpos | bank_transfer', required: true }], run: (f) => post('manual-payment', { amountCents: Math.round(Number(f.amount) * 100), method: f.method }) }),
      actionForm({ label: 'Move booking', fields: [{ name: 'localDate', placeholder: 'YYYY-MM-DD', required: true }, { name: 'localStart', placeholder: 'HH:MM', required: true }], run: (f) => post('move', { reason: f.reason, changes: { localDate: f.localDate, localStart: f.localStart } }) }),
      actionForm({ label: 'Cancel booking', danger: true, fields: [{ name: 'refund', placeholder: 'Refund override ($, optional)', type: 'number' }], run: (f) => post('cancel', { reason: f.reason, ...(f.refund ? { overrideAmountCents: Math.round(Number(f.refund) * 100) } : {}) }) }),
      actionForm({ label: 'Refund', danger: true, fields: [{ name: 'amount', placeholder: 'Amount ($)', type: 'number', required: true }], run: (f) => post('refund', { reason: f.reason, amountCents: Math.round(Number(f.amount) * 100) }) }),
      el('h2', {}, 'Items'), table([{ label: 'Addon', key: 'addon_key' }, { label: 'Variant', key: 'variant_key' }, { label: 'Qty', key: 'quantity' }], d.items),
      el('h2', {}, 'Payments'), table([{ label: 'Kind', key: 'kind' }, { label: 'Provider', key: 'provider' }, { label: 'Status', key: 'status' }, { label: 'Amount', render: (r) => money(r.amount_cents) }], d.payments),
      el('h2', {}, 'Refunds'), table([{ label: 'Status', key: 'status' }, { label: 'Amount', render: (r) => money(r.amount_cents) }, { label: 'Reason', key: 'reason' }], d.refunds),
      el('h2', {}, 'Audit timeline'), table([{ label: 'When', key: 'at' }, { label: 'Who', render: (r) => `${r.actor_role} ${r.actor_id}` }, { label: 'Action', key: 'action' }], d.auditTimeline));
  },

  async new() {
    const form = el('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      try {
        const r = await api('/bookings', { method: 'POST', body: {
          packageKey: f.packageKey, localDate: f.localDate, localStart: f.localStart,
          guests: { adults: Number(f.adults), children: Number(f.children || 0) }, notes: f.notes || undefined, noExpiry: f.noExpiry === 'on' || undefined,
          customer: { name: f.name || undefined, email: f.email || undefined, phone: f.phone || undefined },
        } });
        location.hash = `#/booking/${r.booking?.id ?? r.bookingId ?? r.id}`;
      } catch (err) { form.append(fail(err)); }
    } },
      ...[['packageKey', 'Package key'], ['localDate', 'Date', 'date'], ['localStart', 'Start (HH:MM)'], ['adults', 'Adults', 'number'], ['children', 'Children', 'number'], ['name', 'Customer name'], ['email', 'Email', 'email'], ['phone', 'Phone'], ['notes', 'Notes']]
        .map(([n, l, t]) => field(l, el('input', { name: n, type: t ?? 'text', required: ['packageKey', 'localDate', 'localStart', 'adults'].includes(n) }))),
      field('No hold expiry (explicit)', el('input', { name: 'noExpiry', type: 'checkbox' })), el('button', { class: 'primary' }, 'Create booking'));
    show(el('h1', {}, 'New booking'), form);
  },

  async blocks() {
    const from = new Date(Date.now() - 7 * 864e5).toISOString();
    const to = new Date(Date.now() + 120 * 864e5).toISOString();
    const { blocks } = await api(`/blocks?fromUtc=${encodeURIComponent(from)}&toUtc=${encodeURIComponent(to)}`);
    const form = el('form', { class: 'filters', onsubmit: async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      try { await api('/blocks', { method: 'POST', body: { resourceKey: f.resourceKey || null, fromUtc: new Date(f.from).toISOString(), toUtc: new Date(f.to).toISOString(), reason: f.reason } }); route(); } catch (err) { form.append(fail(err)); }
    } },
      field('Resource (blank = whole venue)', el('input', { name: 'resourceKey' })), field('From', el('input', { name: 'from', type: 'datetime-local', required: true })),
      field('To', el('input', { name: 'to', type: 'datetime-local', required: true })), field('Reason', el('input', { name: 'reason', required: true })), el('button', { class: 'primary' }, 'Add block'));
    show(el('h1', {}, 'Blocks'), form, table([{ label: 'Resource', render: (r) => r.resource_key ?? 'Whole venue' }, { label: 'During', key: 'during' }, { label: 'Reason', key: 'reason' },
      { label: '', render: (r) => el('button', { class: 'danger', onclick: async () => { await api(`/blocks/${r.id}`, { method: 'DELETE' }); route(); } }, 'Delete') }], blocks));
  },

  async customers() {
    const search = hashQuery().get('search') ?? '';
    const { customers } = await api(`/customers?search=${encodeURIComponent(search)}`);
    show(el('h1', {}, 'Customers'),
      el('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); location.hash = `#/customers?search=${encodeURIComponent(e.target.search.value)}`; } }, field('Search', el('input', { name: 'search', value: search })), el('button', {}, 'Search')),
      table([{ label: 'Name', render: (r) => el('a', { href: `#/customer/${r.id}` }, r.name ?? '(none)') }, { label: 'Email', key: 'email' }, { label: 'Phone', key: 'phone_e164' }], customers));
  },

  async customer(id) {
    const d = await api(`/customers/${id}`);
    const c = d.customer;
    show(el('p', {}, el('a', { href: '#/customers' }, '← Customers')), el('h1', {}, c.name ?? '(anonymised)'), el('div', { class: 'card' }, `${c.email ?? ''} ${c.phone_e164 ?? ''}`),
      el('div', { class: 'actions' }, el('button', { onclick: async () => download(new Blob([JSON.stringify(await api(`/customers/${id}/export`), null, 2)], { type: 'application/json' }), `customer-${id}.json`) }, 'Export data (JSON)')),
      actionForm({ label: 'Anonymise customer', danger: true, needsReason: false, run: () => api(`/customers/${id}/anonymise`, { method: 'POST' }).then(route) }),
      el('h2', {}, 'Bookings'), table([{ label: 'Ref', render: (r) => el('a', { href: `#/booking/${r.id}` }, r.ref) }, { label: 'Date', key: 'local_date' }, { label: 'State', key: 'state' }, { label: 'Total', render: (r) => money(r.total_cents) }], d.bookings));
  },

  async reports() {
    const date = hashQuery().get('date') ?? new Date().toISOString().slice(0, 10);
    const [rs, fp, rev] = await Promise.all([api(`/reports/run-sheet?date=${date}`), api(`/reports/food-prep?date=${date}`), api(`/reports/revenue?fromDate=${date.slice(0, 8)}01&toDate=${date}&groupBy=day`)]);
    show(el('h1', {}, 'Reports'),
      el('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); location.hash = `#/reports?date=${e.target.date.value}`; } }, field('Date', el('input', { name: 'date', type: 'date', value: date })), el('button', {}, 'Go'), el('button', { type: 'button', onclick: () => window.print() }, 'Print')),
      el('h2', {}, 'Daily run sheet'), table([{ label: 'Time', key: 'localStart' }, { label: 'Ref', key: 'ref' }, { label: 'Package', key: 'packageName' }, { label: 'Guests', render: (r) => `${r.guestsTotal - r.guestsChildren} adults, ${r.guestsChildren} children` }, { label: 'Notes', key: 'notes' }, { label: 'Dietary', key: 'dietaryNotes' }, { label: 'Collect on arrival', render: (r) => money(r.collectOnArrivalCents) }], rs.runSheet),
      el('h2', {}, 'Food prep'), table([{ label: 'Slot', key: 'localStart' }, { label: 'Addon', key: 'addonKey' }, { label: 'Variant', key: 'variantKey' }, { label: 'Qty', key: 'quantity' }], fp.aggregated),
      fp.malformedBookings.length ? el('p', { class: 'err' }, `Missing required food choice: ${fp.malformedBookings.map((m) => m.ref).join(', ')}`) : null,
      el('h2', {}, 'Revenue (month to date)'), table([{ label: 'Day', key: 'period' }, { label: 'Package', key: 'packageKey' }, { label: 'Bookings', key: 'bookingCount' }, { label: 'Total', render: (r) => money(r.totalCents) }, { label: 'Paid', render: (r) => money(r.paidCents) }, { label: 'Refunded', render: (r) => money(r.refundedCents) }, { label: 'GST', render: (r) => money(r.taxCents) }], rev.revenue));
  },

  async audit() {
    const q = hashQuery();
    const { entries } = await api(`/audit-log?${q}`);
    const f = (n, l) => field(l, el('input', { name: n, value: q.get(n) ?? '' }));
    show(el('h1', {}, 'Audit log'),
      el('form', { class: 'filters', onsubmit: (e) => { e.preventDefault(); location.hash = `#/audit?${new URLSearchParams([...new FormData(e.target)].filter(([, v]) => v))}`; } }, f('actorId', 'Actor'), f('entity', 'Entity'), f('fromDate', 'From (ISO)'), f('toDate', 'To (ISO)'), el('button', {}, 'Filter')),
      table([{ label: 'When', key: 'at' }, { label: 'Actor', render: (r) => `${r.actor_role} ${r.actor_id}` }, { label: 'Action', key: 'action' }, { label: 'Entity', render: (r) => `${r.entity} ${r.entity_id}` }], entries));
  },
};

const NAV = [['today', 'Today'], ['bookings', 'Bookings'], ['new', 'New'], ['blocks', 'Blocks'], ['customers', 'Customers'], ['reports', 'Reports'], ['audit', 'Audit']];

function signIn() {
  show(el('h1', {}, 'Sign in'), el('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); sessionStorage.setItem('adminToken', e.target.token.value.trim()); route(); } },
    field('Bearer token', el('input', { name: 'token', type: 'password', required: true, autocomplete: 'off' })), el('button', { class: 'primary' }, 'Continue')));
}

async function route() {
  const [name = 'today', id] = location.hash.replace(/^#\//, '').split('?')[0].split('/');
  $nav.replaceChildren(...NAV.map(([k, l]) => el('a', { href: `#/${k}`, 'aria-current': k === name ? 'page' : null }, l)));
  if (!getToken()) return signIn();
  try { await (views[name] ?? views.today)(id); } catch (err) {
    if (/Authentication|Not allowed|token/i.test(err.message)) { sessionStorage.removeItem('adminToken'); show(fail(err), el('button', { onclick: signIn }, 'Sign in again')); } else show(fail(err));
  }
}
addEventListener('hashchange', route);
route();
