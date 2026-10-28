/* Home page: audience cards, featured deals, reviews marquee, why preview. */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;

  /* ---- Three audience cards ------------------------------------------ */
  const CARDS = [
    { icon: 'pumpkin', line: 'var(--neon)', tag: 'Families', title: 'Bring the little monsters',
      img: '/assets/img/family.webp', alt: 'A family posing at The Witching Hour',
      text: 'Classic & City courses are family friendly. Little Critters at 3pm, a Family Pass for four, lollies for the brave.',
      cta: { label: 'See family deals', href: '/pricing.html' } },
    { icon: 'cocktail', line: 'var(--pink)', tag: 'Mates & Dates', title: 'Date night, but cursed',
      img: '/assets/img/play-couple.webp', alt: 'A couple playing in the blacklight',
      text: 'Fully licensed bars, the 15+ XXX course, and deals built for couples and crews. Cocktails included.',
      cta: { label: 'Mates & Dates', href: '/pricing.html' } },
    { icon: 'trophy', line: 'var(--purple)', tag: 'Corporate Ghouls', title: 'Team-build in the dark',
      img: '/assets/img/play-group.webp', alt: 'A group laughing on the course',
      text: 'Course + drink per head, or hire a whole site after close. We quote every enquiry — tell us how brave your team is.',
      cta: { label: 'Enquire now', href: '/contact.html' } },
  ];
  const cards = document.getElementById('cards');
  if (cards) {
    CARDS.forEach((c) => {
      cards.append(
        h('div', { class: 'card card--photo reveal', style: { '--accent-line': c.line } },
          h('span', { class: 'card__photo' }, h('img', { src: c.img, alt: c.alt, loading: 'lazy', width: 459, height: 306 })),
          h('span', { class: 'card__icon' }, icon(c.icon)),
          h('span', { class: 'tag' + (c.tag === 'Mates & Dates' ? ' tag--pink' : c.tag === 'Corporate Ghouls' ? ' tag--purple' : ''), text: c.tag }),
          h('h3', { text: c.title, style: 'margin-top:10px' }),
          h('p', { text: c.text }),
          h('div', { class: 'card__cta' }, h('a', { class: 'textlink', href: c.cta.href, text: c.cta.label + ' →' }))
        )
      );
    });
  }

  /* ---- Featured deals ------------------------------------------------- */
  const feat = document.getElementById('featuredDeals');
  if (feat) {
    WH.deals.filter((d) => d.available).slice(0, 3).forEach((d) => feat.append(dealCard(d)));
  }
  function dealCard(d) {
    return h('div', { class: 'deal' + (d.available ? '' : ' is-off') },
      h('div', { class: 'deal__row' },
        h('span', { class: 'deal__name', text: d.name }),
        h('span', { class: 'deal__price', text: d.price ? WH.money(d.price) : 'POA' })
      ),
      h('p', { class: 'deal__desc', text: d.desc }),
      h('div', { class: 'deal__foot' },
        h('span', { class: 'tag tag--' + d.tag, text: d.where }),
        d.when ? h('span', { class: 'deal__when' }, icon('clock'), document.createTextNode(d.when)) : null,
        d.available ? null : h('span', { class: 'tag tag--off', text: 'Currently unavailable' })
      )
    );
  }

  /* ---- Reviews marquee (duplicated for a seamless loop) -------------- */
  const track = document.getElementById('reviewTrack');
  if (track) {
    const make = () => WH.reviews.map((r) =>
      h('figure', { class: 'quote' },
        h('p', { text: '“' + r.quote + '”' }),
        h('figcaption', { class: 'quote__by', text: r.by })
      ));
    make().forEach((n) => track.append(n));
    make().forEach((n) => track.append(n)); // second copy so -50% wraps seamlessly
  }

  /* ---- Why preview --------------------------------------------------- */
  const why = document.getElementById('whyPreview');
  if (why) {
    WH.why.slice(0, 3).forEach((w) =>
      why.append(
        h('div', { class: 'card reveal' },
          h('span', { class: 'card__icon' }, icon(w.icon)),
          h('h3', { text: w.title }),
          h('p', { text: w.text })
        )
      )
    );
  }

  if (WH.markReveals) WH.markReveals();
})();
