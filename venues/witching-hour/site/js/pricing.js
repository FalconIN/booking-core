/* Pricing & Deals: per-person tables + the full deals grid (incl. the two
   switched-off deals, shown greyed-out — mirrors the real core toggle). */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;
  const money = WH.money;

  /* ---- Per-person pricing table -------------------------------------- */
  const tbl = document.getElementById('priceTable');
  if (tbl) {
    const cell = (v) => h('td', { class: 'num', text: v == null ? '—' : money(v) });
    tbl.append(
      h('caption', { text: 'Per person, per round' }),
      h('thead', {}, h('tr', {},
        h('th', { text: 'Round' }), h('th', { text: 'Where' }),
        h('th', { style: 'text-align:right', text: 'Adult' }),
        h('th', { style: 'text-align:right', text: 'Teen' }),
        h('th', { style: 'text-align:right', text: 'Child' })
      )),
      h('tbody', {}, WH.pricing.map((p) =>
        h('tr', {},
          h('td', {}, h('b', { text: p.pkg }), h('div', { class: 'muted', style: 'font-size:.82rem', text: p.note })),
          h('td', { class: 'muted', text: p.where }),
          cell(p.adult), cell(p.teen), cell(p.child)
        )))
    );
  }

  /* ---- Full deals grid, grouped so it isn't one big wall of cards ----- */
  const grid = document.getElementById('dealsGrid');
  if (grid) {
    const dealCard = (d) => h('div', { class: 'deal reveal' },
      h('div', { class: 'deal__row' },
        h('span', { class: 'deal__name', text: d.name }),
        h('span', { class: 'deal__price', text: d.price ? money(d.price) : 'POA' })
      ),
      h('p', { class: 'deal__desc', text: d.desc }),
      h('div', { class: 'deal__foot' },
        h('span', { class: 'tag' + (WH.whereTag(d.where) ? ' tag--' + WH.whereTag(d.where) : ''), text: d.where }),
        d.when ? h('span', { class: 'deal__when' }, icon('clock'), document.createTextNode(d.when)) : null
      ));

    // Deals currently switched off (available:false) aren't shown here at
    // all — this is the sales page, not the booking app's toggle demo.
    const GROUPS = [
      { title: 'Anytime deals', test: (d) => d.available && !d.when },
      { title: 'Time-restricted deals', test: (d) => d.available && !!d.when },
    ];
    const chev = () => { const s = icon('arrowR'); s.setAttribute('class', 'deals-group__chev'); s.style.transform = 'rotate(90deg)'; return s; };

    GROUPS.forEach((g) => {
      const items = WH.deals.filter(g.test);
      if (!items.length) return;
      grid.append(
        h('details', { class: 'deals-group reveal', open: g.startOpen === false ? null : '' },
          h('summary', { class: 'deals-group__summary' },
            h('span', { class: 'deals-group__title' }, h('span', { text: g.title }), h('span', { class: 'deals-group__count', text: String(items.length) })),
            chev()),
          h('div', { class: 'deals-group__body' },
            h('div', { class: 'deal-grid' }, items.map(dealCard)))
        )
      );
    });
  }

  /* ---- Corporate strip ----------------------------------------------- */
  const corp = document.getElementById('corporateStrip');
  if (corp) {
    corp.append(
      h('span', { class: 'tag tag--purple', text: WH.corporate.name }),
      h('h3', { class: 'h-lg', style: 'margin:12px 0', text: 'Teams, parties & whole-venue hire' }),
      h('p', { class: 'muted', style: 'max-width:60ch;margin-inline:auto', text: WH.corporate.desc }),
      h('a', { class: 'btn btn--primary', href: '/contact.html', style: 'margin-top:20px', text: 'Send a corporate enquiry' })
    );
  }

  if (WH.markReveals) WH.markReveals();
})();
