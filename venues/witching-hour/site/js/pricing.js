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

  /* ---- Full deals grid ----------------------------------------------- */
  const grid = document.getElementById('dealsGrid');
  if (grid) {
    WH.deals.forEach((d) => {
      grid.append(
        h('div', { class: 'deal reveal' + (d.available ? '' : ' is-off') },
          h('div', { class: 'deal__row' },
            h('span', { class: 'deal__name', text: d.name }),
            h('span', { class: 'deal__price', text: d.price ? money(d.price) : 'POA' })
          ),
          h('p', { class: 'deal__desc', text: d.desc }),
          h('div', { class: 'deal__foot' },
            h('span', { class: 'tag tag--' + d.tag, text: d.where }),
            d.when ? h('span', { class: 'deal__when' }, icon('clock'), document.createTextNode(d.when)) : null,
            d.available ? null : h('span', { class: 'tag tag--off', text: 'Currently unavailable' })
          )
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
