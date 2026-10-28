/* Locations: the two sites, their courses, addresses and opening hours. */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;

  const grid = document.getElementById('locGrid');
  if (!grid) return;

  WH.locations.forEach((loc) => {
    grid.append(
      h('div', { class: 'loc reveal' },
        h('div', { class: 'loc__scene' + (loc.scene === 'ghost' ? ' loc__scene--purple' : '') },
          loc.photo ? h('img', { src: loc.photo, alt: loc.photoAlt || '', loading: 'lazy', width: 609, height: 400 }) : icon(loc.scene)),
        h('span', { class: 'tag' + (loc.scene === 'ghost' ? ' tag--purple' : ''), text: loc.place }),
        h('h3', { style: 'margin:10px 0 2px', text: loc.name }),
        h('p', { class: 'loc__addr' }, icon('pin'), document.createTextNode(' ' + loc.addr)),
        h('p', { class: 'muted', style: 'margin-bottom:16px', text: loc.blurb }),
        h('ul', { class: 'loc__hours' }, loc.hours.map((r) =>
          h('li', {}, h('span', { text: r.d }), h('b', { text: r.h })))),
        h('p', { class: 'eyebrow', text: 'Courses' }),
        h('ul', { class: 'ticks', style: 'margin-top:6px' }, loc.courses.map((c) => h('li', { text: c }))),
        h('div', { style: 'display:flex;gap:12px;flex-wrap:wrap;margin-top:8px' },
          h('a', { class: 'btn btn--primary btn--sm', href: '/app/', text: 'Book this site' }),
          h('a', { class: 'btn btn--ghost btn--sm', href: loc.maps, target: '_blank', rel: 'noopener', text: 'Directions' })
        )
      )
    );
  });

  if (WH.markReveals) WH.markReveals();
})();
