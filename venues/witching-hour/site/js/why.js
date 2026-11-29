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

  /* A different three reviews to the homepage marquee, picked for spread
     across the audience segments (corporate, family, date night). */
  const quotes = document.getElementById('whyQuotes');
  if (quotes) {
    const picks = ['Priya, Scary City', 'The Okafor whānau', 'Sam & Jordan'];
    picks.map((by) => WH.reviews.find((r) => r.by === by)).filter(Boolean).forEach((r) =>
      quotes.append(
        h('div', { class: 'card reveal' },
          h('p', { style: 'font-style:italic', text: '“' + r.quote + '”' }),
          h('p', { class: 'muted', style: 'margin-top:14px;font-weight:700;color:var(--neon)', text: r.by })
        )
      )
    );
  }

  /* Three real FAQ entries (same data as faq.html), not a separate set of
     answers to keep in sync. */
  const faqTeaser = document.getElementById('whyFaqTeaser');
  if (faqTeaser) {
    const picks = ['Is it actually scary?', 'Do I need to book?', 'Can we have a drink?'];
    picks.map((q) => WH.faq.find((f) => f.q === q)).filter(Boolean).forEach((f) =>
      faqTeaser.append(
        h('div', { class: 'card reveal' },
          h('h3', { style: 'font-size:1.05rem', text: f.q }),
          h('p', { class: 'muted', style: 'margin-top:8px', text: f.a })
        )
      )
    );
  }

  if (WH.markReveals) WH.markReveals();
})();
