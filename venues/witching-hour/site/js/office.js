/* Back Office (demo): renders the faked enquiry inbox and issued vouchers from
   the venue-layer store (localStorage). Enquiry status (new/quoted/confirmed)
   is editable and persists. All DOM is built with createElement via WH.h. */
(function () {
  const WH = window.WH;
  const store = window.WHStore;
  const h = WH.h;
  const icon = WH.icon;

  const fmt = (ms) => {
    try {
      return new Date(ms).toLocaleString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
    } catch (e) { return ''; }
  };
  const money = (cents) => '$' + (Math.round(cents) / 100).toFixed(2);

  function render() {
    renderStats();
    renderEnquiries();
    renderVouchers();
  }

  /* ---- Stats ---------------------------------------------------------- */
  function renderStats() {
    const stats = document.getElementById('officeStats');
    if (!stats) return;
    const c = store.counts();
    const card = (iconName, line, big, label, href) => {
      const inner = [
        h('span', { class: 'card__icon' }, icon(iconName)),
        h('div', { class: 'deal__price', style: 'font-size:2.2rem', text: String(big) }),
        h('p', { class: 'muted', text: label }),
      ];
      return href
        ? h('a', { class: 'card', style: { '--accent-line': line }, href, target: '_blank', rel: 'noopener' }, ...inner, h('p', { class: 'textlink', style: 'margin-top:8px', text: 'Open admin →' }))
        : h('div', { class: 'card', style: { '--accent-line': line } }, ...inner);
    };
    stats.replaceChildren(
      card('ghost', 'var(--pink)', c.enquiries, c.enquiries === 1 ? 'enquiry in the inbox' : 'enquiries in the inbox'),
      card('gift', 'var(--neon)', c.vouchers, c.vouchers === 1 ? 'voucher issued' : 'vouchers issued'),
      card('trophy', 'var(--purple)', '→', 'Real bookings & one calendar', '/admin')
    );
  }

  /* ---- Enquiry inbox -------------------------------------------------- */
  function statusSeg(rec) {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Enquiry status' });
    store.ENQUIRY_STATUSES.forEach((s) => {
      const on = rec.status === s;
      seg.append(h('button', {
        type: 'button', 'data-s': s, class: on ? 'is-on' : '', 'aria-pressed': on ? 'true' : 'false',
        text: s.charAt(0).toUpperCase() + s.slice(1),
        onclick: () => { store.setEnquiryStatus(rec.id, s); render(); },
      }));
    });
    return seg;
  }
  function metaItem(label, value) {
    return value ? h('div', {}, h('dt', { text: label }), h('dd', { text: value })) : null;
  }
  function enquiryCard(rec) {
    const meta = h('dl', { class: 'enq__meta' },
      metaItem('Site', rec.siteLabel),
      metaItem('Email', rec.email),
      metaItem('Phone', rec.phone),
      metaItem('Preferred dates', rec.dates),
      metaItem('Group size', rec.group),
      metaItem('Hire', rec.hireLabel),
      metaItem('Drinks / food', rec.catering),
      metaItem('Received', fmt(rec.created)));
    return h('article', { class: 'enq', 'data-status': rec.status },
      h('div', { class: 'enq__top' },
        h('div', {},
          h('div', { class: 'enq__name', text: rec.name + (rec.company ? ' · ' + rec.company : '') }),
          h('div', { class: 'enq__sub', text: 'Ref ' + rec.id })),
        statusSeg(rec)),
      meta,
      rec.message ? h('p', { class: 'enq__msg', text: rec.message }) : null);
  }
  function renderEnquiries() {
    const list = document.getElementById('enquiryList');
    if (!list) return;
    const items = store.listEnquiries();
    if (!items.length) {
      list.replaceChildren(h('div', { class: 'empty' }, h('p', { text: 'No enquiries yet.' }), h('p', {}, h('a', { class: 'textlink', href: '/contact.html', text: 'Send a test corporate enquiry →' }))));
      return;
    }
    list.replaceChildren(...items.map(enquiryCard));
  }

  /* ---- Vouchers ------------------------------------------------------- */
  function voucherRow(rec) {
    const who = [rec.to ? 'for ' + rec.to : null, rec.from ? 'from ' + rec.from : null].filter(Boolean).join(' · ');
    return h('div', { class: 'vch' },
      h('div', {},
        h('div', { class: 'vch__code', text: rec.code }),
        h('div', { class: 'vch__meta', text: [rec.label, who, fmt(rec.created)].filter(Boolean).join(' · ') })),
      h('div', { class: 'vch__amt', text: money(rec.amount_cents ?? (rec.amount || 0) * 100) }));
  }
  function renderVouchers() {
    const list = document.getElementById('voucherList');
    if (!list) return;
    const items = store.listVouchers();
    if (!items.length) {
      list.replaceChildren(h('div', { class: 'empty' }, h('p', { text: 'No vouchers issued yet.' }), h('p', {}, h('a', { class: 'textlink', href: '/vouchers.html', text: 'Buy a test voucher →' }))));
      return;
    }
    list.replaceChildren(...items.map(voucherRow));
  }

  /* ---- Clear --------------------------------------------------------- */
  const clearBtn = document.getElementById('clearBtn');
  if (clearBtn) clearBtn.addEventListener('click', () => { store.clear(); render(); });

  render();
})();
