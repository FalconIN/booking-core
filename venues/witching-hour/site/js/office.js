/* The Witching Hour — Back Office dashboard (bento).
   Bookings come from the live admin API (staff key, held in sessionStorage);
   corporate enquiries and passes come from the venue-layer store (WHStore,
   localStorage). All DOM via createElement (WH.h) — no data-to-markup. */
(function () {
  const WH = window.WH;
  const store = window.WHStore;
  const h = WH.h;
  const icon = WH.icon;
  const $ = (s) => document.querySelector(s);

  const TOKEN_KEY = 'wh-office-token';
  let token = null;
  let cfg = null; // /admin/config
  const resourceName = (key) => cfg?.resources?.find((r) => r.key === key)?.name ?? key;
  const findPkg = (key) => cfg?.packages?.find((p) => p.key === key) ?? null;
  const packageName = (key) => findPkg(key)?.name ?? key;
  const packageLoc = (key) => (findPkg(key)?.resource_keys ?? []).map(resourceName).join(', ') || '—';
  const capByKey = (key) => cfg?.resources?.find((r) => r.key === key)?.capacity ?? 0;
  const pkgResourceKey = (key) => findPkg(key)?.resource_keys?.[0] ?? null;
  const toMin = (t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));
  const dateIdx = (d) => Math.round(Date.parse(String(d) + 'T00:00:00Z') / 86400000);

  const money = (cents) => '$' + (Math.round(cents) / 100).toFixed(2);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function dayLabel(d) {
    if (!d) return '';
    const [y, m, day] = String(d).split('-').map(Number);
    if (!y) return String(d);
    return `${WD[new Date(y, m - 1, day).getDay()]} ${day} ${MONTHS[m - 1]}`;
  }
  const hhmm = (t) => String(t ?? '').slice(0, 5);
  const fmtTs = (ms) => { try { return new Date(ms).toLocaleString('en-NZ', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }); } catch (e) { return ''; } };

  async function adminGet(path, query) {
    const qs = query ? '?' + new URLSearchParams(query) : '';
    const res = await fetch('/api/v1/admin' + path + qs, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + token } });
    if (res.status === 401 || res.status === 403) { const e = new Error('unauthorised'); e.auth = true; throw e; }
    if (!res.ok) throw new Error('Request failed (' + res.status + ')');
    return res.json();
  }

  /* ---- Sign in -------------------------------------------------------- */
  function showSignin(msg) {
    $('#dash').classList.add('hidden');
    $('#signin').classList.remove('hidden');
    const err = $('#signinErr');
    if (msg) { err.textContent = msg; err.classList.remove('hidden'); } else err.classList.add('hidden');
    $('#key').focus();
  }
  async function trySignin(key) {
    token = key.trim();
    if (!token) return showSignin('Enter your access key.');
    try {
      await adminGet('/me');
      try { sessionStorage.setItem(TOKEN_KEY, token); } catch (e) { /* ignore */ }
      await load();
    } catch (err) {
      token = null;
      showSignin(err.auth ? 'That key was not accepted.' : 'Could not reach the booking engine.');
    }
  }
  function signout() {
    token = null;
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
    $('#key').value = '';
    showSignin();
  }

  /* ---- Load + render -------------------------------------------------- */
  async function load() {
    $('#signin').classList.add('hidden');
    $('#dash').classList.remove('hidden');
    let me, today, cfgRes, bookingsRes;
    try {
      [cfgRes, me, today] = await Promise.all([adminGet('/config'), adminGet('/me'), adminGet('/today')]);
      cfg = cfgRes;
      // Page through every booking from today on (limit caps at 200), so the
      // business totals cover the whole fortnight, not just the first page.
      const all = [];
      for (let offset = 0; offset < 2000; offset += 200) {
        const r = await adminGet('/bookings', { from_date: today.today, sort: 'local_date', dir: 'asc', limit: '200', offset: String(offset) });
        const rows = r.bookings ?? [];
        all.push(...rows);
        if (rows.length < 200) break;
      }
      bookingsRes = { bookings: all };
    } catch (err) {
      if (err.auth) return signout();
      $('#bento').replaceChildren(h('div', { class: 'tile tile--full' }, h('p', { class: 'empty', text: 'Could not load bookings from the engine. Is the server running?' })));
      return;
    }
    renderGreeting(me, today);
    renderBento(today, bookingsRes.bookings ?? []);
  }

  function renderGreeting(me, today) {
    const hour = new Date().getHours();
    const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
    $('#greet').replaceChildren(document.createTextNode('Good ' + part + ', '), h('span', { text: (me.name || 'Staff').split(' ')[0] }));
    $('#greetSub').textContent = `${dayLabel(today.today)} · ${today.bookings_today ?? 0} booked today · ${money(today.revenue_today ?? 0)} taken today · both sites`;
  }

  /* ---- Tiles ---------------------------------------------------------- */
  function tile(cls, accent, label, iconName, ...body) {
    return h('div', { class: 'tile ' + (cls || ''), style: accent ? { '--accent': accent } : null },
      h('div', { class: 'tile__label' }, iconName ? icon(iconName) : null, h('span', { text: label })),
      ...body);
  }
  const kpi = (label, iconName, accentCls, num, sub) =>
    h('div', { class: 'tile ' + (accentCls || '') },
      h('div', { class: 'tile__label' }, icon(iconName), h('span', { text: label })),
      h('div', { class: 'kpi__num', text: num }),
      sub ? h('div', { class: 'kpi__sub', text: sub }) : null);

  const isLive = (b) => !['cancelled', 'expired', 'no_show'].includes(b.state);

  function renderBento(today, bookings) {
    const bento = $('#bento');
    const live = bookings.filter(isLive);
    const revenueCents = live.reduce((s, b) => s + (b.total_cents || 0), 0);
    const guestsAhead = live.reduce((s, b) => s + (b.guests_total || 0), 0);
    const byPkg = new Map();
    for (const b of live) { const e = byPkg.get(b.package_key) ?? { count: 0, rev: 0 }; e.count += 1; e.rev += b.total_cents || 0; byPkg.set(b.package_key, e); }

    const nodes = [
      // Business KPIs (forward-looking; today sits in the greeting line above).
      kpi('Revenue booked', 'trophy', '', money(revenueCents), `next ${live.length ? '2 weeks' : 'fortnight'} · ${live.length} bookings`),
      kpi('Bookings ahead', 'ticket', 'tile--pink', String(live.length), 'held + confirmed'),
      kpi('Guests ahead', 'skull', 'tile--orange', String(guestsAhead), 'across both sites'),
      kpi('Owing now', 'bat', 'tile--purple', money(today.balance_owing_cents ?? 0), (today.balances_due?.length ?? 0) + ' with a balance'),
      // Trends + mix
      revenueTrendTile(live, today.today),
      weekTile(today.upcoming_days ?? []),
      locationTile(live),
      occupancyTile(live),
      topPackagesTile(byPkg),
      attentionTile(today.needs_attention ?? []),
      // The full bookings ledger
      bookingsTile(bookings),
      // Venue-layer: corporate pipeline + passes
      enquiriesTile(),
      vouchersTile(),
    ];
    bento.replaceChildren(...nodes);
  }

  function topPackagesTile(byPkg) {
    const entries = [...byPkg.entries()].map(([k, v]) => ({ name: packageName(k), ...v })).sort((a, b) => b.rev - a.rev).slice(0, 6);
    const max = Math.max(1, ...entries.map((e) => e.rev));
    const palette = ['var(--neon)', 'var(--purple)', 'var(--pink)', 'var(--orange)'];
    const body = entries.length
      ? h('div', { class: 'locsplit' }, entries.map((e, i) =>
          h('div', { class: 'locrow' },
            h('span', { class: 'locrow__name' }, h('b', { text: e.name })),
            h('span', { class: 'drow__amt', text: money(e.rev) }),
            h('span', { class: 'locrow__bar' }, h('span', { class: 'locrow__fill', style: { width: Math.round((e.rev / max) * 100) + '%', background: palette[i % palette.length], boxShadow: '0 0 12px ' + palette[i % palette.length] } })))))
      : h('p', { class: 'empty', text: 'No sales booked yet.' });
    return tile('tile--2', 'var(--orange)', 'Top sellers (booked ahead)', 'trophy', body);
  }

  function attentionTile(items) {
    const rows = items.slice(0, 8).map((b) => {
      const [tone, label] = statusOf(b);
      return h('div', { class: 'drow', style: 'grid-template-columns:86px 1fr auto' },
        h('span', { class: 'drow__when', text: `${dayLabel(b.local_date)} ${hhmm(b.local_start)}` }),
        h('span', { class: 'drow__what' }, h('b', { text: packageName(b.package_key) }), h('span', { text: b.ref })),
        h('span', { class: 'stat stat--' + tone, text: label }));
    });
    const body = rows.length
      ? h('div', { class: 'dlist scrolly' }, rows)
      : h('p', { class: 'empty', text: 'Nothing needs chasing. Spooky.' });
    return tile('tile--2', 'var(--pink)', `Needs attention (${items.length})`, 'bat', body);
  }

  // Revenue booked per day over the fortnight, with a this-week / next-week
  // split so the owner sees whether the forward book is building.
  function revenueTrendTile(live, todayStr) {
    const t0 = dateIdx(todayStr);
    const perDay = new Map();
    for (const b of live) { const k = dateIdx(b.local_date); perDay.set(k, (perDay.get(k) || 0) + (b.total_cents || 0)); }
    const days = [];
    for (let i = 0; i < 14; i++) days.push({ i, cents: perDay.get(t0 + i) || 0 });
    const max = Math.max(1, ...days.map((d) => d.cents));
    const wk1 = days.slice(0, 7).reduce((s, d) => s + d.cents, 0);
    const wk2 = days.slice(7).reduce((s, d) => s + d.cents, 0);
    const delta = wk1 > 0 ? Math.round(((wk2 - wk1) / wk1) * 100) : (wk2 > 0 ? 100 : 0);
    const head = h('div', { class: 'trendhead' },
      h('span', { class: 'trendhead__wk' }, 'This week', h('b', { text: money(wk1) })),
      h('span', { class: 'trendhead__wk' }, 'Next week', h('b', { text: money(wk2), style: 'color:var(--purple)' })),
      h('span', { class: 'trendhead__delta ' + (delta >= 0 ? 'up' : 'down'), text: (delta >= 0 ? '▲ ' : '▼ ') + Math.abs(delta) + '%' }));
    const spark = h('div', { class: 'spark' }, days.map((d) =>
      h('span', { class: 'spark__bar' + (d.i >= 7 ? ' next' : ''), title: money(d.cents), style: { height: Math.max(2, Math.round((d.cents / max) * 72)) + 'px' } })));
    const axis = h('div', { class: 'spark__axis' }, h('span', { text: 'This week' }), h('span', { text: 'Next week' }));
    return tile('tile--2', 'var(--neon)', 'Revenue trend (booked)', 'trophy', head, spark, axis);
  }

  // Peak concurrency per site (a sweep over every booking's [start, end) in the
  // fortnight) against the resource's capacity — how full each course gets at
  // its busiest, not a whole-day total compared to a per-slot limit.
  function occupancyTile(live) {
    const bySite = new Map();
    for (const b of live) {
      const rk = pkgResourceKey(b.package_key);
      if (!rk) continue;
      if (!bySite.has(rk)) bySite.set(rk, []);
      bySite.get(rk).push(b);
    }
    const rows = [...bySite.entries()].map(([rk, list]) => {
      const cap = capByKey(rk);
      const events = [];
      for (const b of list) {
        const start = dateIdx(b.local_date) * 1440 + toMin(b.local_start);
        const g = b.guests_total || 0;
        events.push([start, g], [start + (b.duration_min || 60), -g]);
      }
      events.sort((a, c) => a[0] - c[0] || a[1] - c[1]); // ends before starts at a tie
      let cur = 0, peak = 0;
      for (const [, d] of events) { cur += d; if (cur > peak) peak = cur; }
      return { site: resourceName(rk), cap, peak, pct: cap ? Math.round((peak / cap) * 100) : 0 };
    }).sort((a, b) => b.pct - a.pct);
    const body = rows.length
      ? h('div', { class: 'occ' }, rows.map((r, i) => {
          const hot = r.pct >= 85;
          return h('div', {},
            h('div', { class: 'occrow__top' },
              h('span', { class: 'occrow__name' }, icon(i === 0 ? 'witch' : 'ghost'), h('b', { text: r.site })),
              h('span', { class: 'occrow__pct' + (hot ? ' hot' : ''), text: r.pct + '%' })),
            h('span', { class: 'occrow__bar' }, h('span', { class: 'occrow__fill' + (hot ? ' hot' : ''), style: { width: Math.min(100, r.pct) + '%' } })),
            h('p', { class: 'occrow__sub', text: `Peak ${r.peak} of ${r.cap} players at its busiest` }));
        }))
      : h('p', { class: 'empty', text: 'No upcoming bookings to measure.' });
    return tile('tile--2', 'var(--purple)', 'Peak occupancy by site', 'pin', body);
  }

  function weekTile(days) {
    const max = Math.max(1, ...days.map((d) => d.bookings));
    const bars = days.length
      ? h('div', { class: 'weekbars' }, days.map((d) =>
          h('div', { class: 'weekbar' },
            h('span', { class: 'weekbar__day', text: dayLabel(d.local_date) }),
            h('span', { class: 'weekbar__track' }, h('span', { class: 'weekbar__fill', style: { width: Math.round((d.bookings / max) * 100) + '%' } })),
            h('span', { class: 'weekbar__n', text: `${d.bookings} · ${d.guests}p` }))))
      : h('p', { class: 'empty', text: 'Nothing booked in the week ahead yet.' });
    return tile('tile--2', 'var(--neon)', 'The week ahead', 'clock', bars);
  }

  function locationTile(bookings) {
    const counts = new Map();
    for (const b of bookings) {
      if (['cancelled', 'expired', 'no_show'].includes(b.state)) continue;
      const loc = packageLoc(b.package_key);
      counts.set(loc, (counts.get(loc) ?? 0) + 1);
    }
    const entries = [...counts.entries()].filter(([k]) => k !== '—').sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...entries.map(([, n]) => n));
    const palette = ['var(--neon)', 'var(--purple)', 'var(--pink)', 'var(--orange)'];
    const body = entries.length
      ? h('div', { class: 'locsplit' }, entries.map(([name, n], i) =>
          h('div', { class: 'locrow' },
            h('span', { class: 'locrow__name' }, icon(i === 0 ? 'witch' : 'ghost'), h('b', { text: name })),
            h('span', { class: 'locrow__n', text: String(n) }),
            h('span', { class: 'locrow__bar' }, h('span', { class: 'locrow__fill', style: { width: Math.round((n / max) * 100) + '%', background: palette[i % palette.length], boxShadow: '0 0 12px ' + palette[i % palette.length] } })))))
      : h('p', { class: 'empty', text: 'No upcoming bookings to split by site.' });
    return tile('tile--2', 'var(--purple)', 'Upcoming by site', 'pin', body);
  }

  function statusOf(b) {
    if (b.state === 'held') return ['held', 'Held'];
    if (b.state === 'cancelled') return ['owing', 'Cancelled'];
    if (b.paid_cents >= b.total_cents && b.total_cents > 0) return ['paid', 'Paid'];
    if (b.total_cents > b.paid_cents) return ['owing', 'Owing'];
    return ['paid', b.state];
  }
  function bookingsTile(bookings) {
    const live = bookings.filter((b) => !['cancelled', 'expired', 'no_show'].includes(b.state));
    const rows = live.slice(0, 16).map((b) => {
      const [tone, label] = statusOf(b);
      return h('div', { class: 'drow' },
        h('span', { class: 'drow__when', text: `${dayLabel(b.local_date)} ${hhmm(b.local_start)}` }),
        h('span', { class: 'drow__what' }, h('b', { text: packageName(b.package_key) }), h('span', { text: `${b.ref} · ${b.guests_total} guest${b.guests_total === 1 ? '' : 's'}` })),
        h('span', { class: 'drow__loc', text: packageLoc(b.package_key) }),
        h('span', { class: 'stat stat--' + tone, text: label }),
        h('span', { class: 'drow__amt', text: money(b.total_cents) }));
    });
    const body = live.length
      ? [h('div', { class: 'dlist scrolly' }, rows),
         h('p', { class: 'tile__foot' }, h('a', { class: 'textlink', href: '/admin', target: '_blank', rel: 'noopener', text: `See all ${live.length} in the full admin →` }))]
      : [h('p', { class: 'empty', text: 'No upcoming bookings.' })];
    return tile('tile--full', 'var(--neon)', 'Upcoming bookings', 'ticket', ...body);
  }

  /* ---- Enquiries (store) --------------------------------------------- */
  function enquiryCard(rec) {
    const seg = h('div', { class: 'seg' }, store.ENQUIRY_STATUSES.map((s) => {
      const on = rec.status === s;
      return h('button', { type: 'button', 'data-s': s, class: on ? 'is-on' : '', text: s.charAt(0).toUpperCase() + s.slice(1),
        onclick: () => { store.setEnquiryStatus(rec.id, s); renderEnquiriesInto(); } });
    }));
    const bits = [rec.siteLabel, rec.group ? rec.group + ' people' : null, rec.hireLabel, rec.dates].filter(Boolean).join(' · ');
    return h('article', { class: 'enq', 'data-status': rec.status },
      h('div', { class: 'enq__top' },
        h('div', {}, h('div', { class: 'enq__name', text: rec.name + (rec.company ? ' · ' + rec.company : '') }), h('div', { class: 'enq__sub', text: bits || rec.email })),
        seg),
      rec.message ? h('p', { class: 'enq__msg', text: rec.message }) : null);
  }
  function renderEnquiriesInto() {
    const box = document.getElementById('enqBox');
    if (!box) return;
    const items = store.listEnquiries();
    const by = (s) => items.filter((e) => e.status === s).length;
    if (items.length) {
      const funnel = h('p', { class: 'kpi__sub', style: 'margin:0 0 10px' }, `${by('new')} new · ${by('quoted')} quoted · ${by('confirmed')} confirmed`);
      box.replaceChildren(funnel, h('div', { class: 'scrolly' }, items.map(enquiryCard)));
    } else {
      box.replaceChildren(h('div', { class: 'empty' }, h('p', { text: 'No corporate enquiries yet.' }), h('p', {}, h('a', { class: 'textlink', href: '/contact.html', text: 'Send a test enquiry →' }))));
    }
  }
  function enquiriesTile() {
    const count = store.listEnquiries().length;
    const t = tile('tile--2', 'var(--pink)', `Corporate enquiries (${count})`, 'ghost', h('div', { id: 'enqBox' }));
    setTimeout(renderEnquiriesInto, 0);
    return t;
  }

  /* ---- Vouchers (store) ---------------------------------------------- */
  function vouchersTile() {
    const items = store.listVouchers();
    const total = items.reduce((s, v) => s + (v.amount_cents ?? (v.amount || 0) * 100), 0);
    const sub = items.length ? h('p', { class: 'kpi__sub', style: 'margin:0 0 10px' }, `${money(total)} in passes outstanding`) : null;
    const body = items.length
      ? h('div', { class: 'scrolly' }, items.map((v) =>
          h('div', { class: 'vch' },
            h('div', {}, h('div', { class: 'vch__code', text: v.code }), h('div', { class: 'vch__meta', text: [v.label, v.to ? 'for ' + v.to : null, fmtTs(v.created)].filter(Boolean).join(' · ') })),
            h('div', { class: 'vch__amt', text: money(v.amount_cents ?? (v.amount || 0) * 100) }))))
      : h('div', { class: 'empty' }, h('p', { text: 'No passes sold yet.' }), h('p', {}, h('a', { class: 'textlink', href: '/vouchers.html', text: 'Sell a test voucher →' })));
    return tile('tile--2', 'var(--neon)', `Passes sold (${items.length})`, 'gift', sub, body);
  }

  /* ---- Boot ----------------------------------------------------------- */
  $('#signinBtn').addEventListener('click', () => trySignin($('#key').value));
  $('#key').addEventListener('keydown', (e) => { if (e.key === 'Enter') trySignin($('#key').value); });
  $('#signout').addEventListener('click', signout);

  let saved = null;
  try { saved = sessionStorage.getItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  if (saved) trySignin(saved);
  else showSignin();
})();
