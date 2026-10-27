/* FAQ accordion + the pre-payment rules panel (the brief's required
   warnings: strobe/epilepsy, no refunds if too scary, uneven floor, don't
   touch props, no dogs, fog not guaranteed). */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;

  const rules = document.getElementById('rulesGrid');
  if (rules) {
    WH.rules.forEach((r) =>
      rules.append(
        h('div', { class: 'rule reveal' }, icon(r.icon),
          h('div', {}, h('h4', { text: r.title }), h('p', { text: r.text })))
      )
    );
  }

  const faq = document.getElementById('faqList');
  if (faq) {
    WH.faq.forEach((item, i) =>
      faq.append(
        h('div', { class: 'acc' },
          h('button', { class: 'acc__q', type: 'button', 'aria-expanded': 'false', id: 'faq-q-' + i }, document.createTextNode(item.q)),
          h('div', { class: 'acc__a', role: 'region', 'aria-labelledby': 'faq-q-' + i }, h('p', { text: item.a }))
        )
      )
    );
    if (WH.initAccordions) WH.initAccordions(faq);
  }

  if (WH.markReveals) WH.markReveals();
})();
