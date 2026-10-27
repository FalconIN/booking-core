/* Leaderboards: one board per site. "One putt away from eternal glory."
   Scores and names are FAKE demo data (see data.js). */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;

  const grid = document.getElementById('boards');
  if (!grid) return;

  WH.boards.forEach((b) => {
    grid.append(
      h('div', { class: 'board reveal' },
        h('div', { class: 'board__head' },
          h('h3', { text: b.loc }),
          h('span', { class: 'tag', text: b.course })
        ),
        h('ol', {}, b.rows.map((r) =>
          h('li', {}, h('span', { class: 'who', text: r.name }), h('span', { class: 'score', text: r.score + ' strokes' }))))
      )
    );
  });

  if (WH.markReveals) WH.markReveals();
})();
