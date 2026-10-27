/* Why Choose Us: the full reasons grid + a pitch split. */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;

  const grid = document.getElementById('whyGrid');
  if (grid) {
    WH.why.forEach((w) =>
      grid.append(
        h('div', { class: 'card reveal' },
          h('span', { class: 'card__icon' }, icon(w.icon)),
          h('h3', { text: w.title }),
          h('p', { text: w.text })
        )
      )
    );
  }

  const stats = document.getElementById('whyStats');
  if (stats) {
    [['2', 'haunted sites'], ['39', 'holes in total'], ['15+', 'XXX course age gate'], ['∞', 'screams']].forEach(([n, l]) =>
      stats.append(
        h('div', { class: 'card reveal', style: 'text-align:center' },
          h('div', { class: 'deal__price', style: 'font-size:2.6rem', text: n }),
          h('p', { class: 'muted', text: l })
        )
      )
    );
  }

  if (WH.markReveals) WH.markReveals();
})();
