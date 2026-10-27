/* Vouchers / gift cards shop. The checkout here is a presentational DEMO stub
   that issues a code client-side so the page is clickable end to end. A later
   scope area replaces submit() with a venue-layer store that persists the
   voucher and surfaces it in admin (brief: "voucher purchase returns a code"). */
(function () {
  const WH = window.WH;
  const h = WH.h;
  const icon = WH.icon;
  const money = WH.money;

  const grid = document.getElementById('voucherGrid');
  const formWrap = document.getElementById('voucherForm');
  if (!grid || !formWrap) return;

  let chosen = WH.vouchers[0];

  const cards = WH.vouchers.map((v) => {
    const card = h('button', { class: 'deal', type: 'button', style: 'text-align:left;cursor:pointer', 'aria-pressed': 'false' },
      h('span', { class: 'card__icon', style: 'width:34px;height:34px' }, icon('gift')),
      h('div', { class: 'deal__row', style: 'margin-top:8px' },
        h('span', { class: 'deal__name', text: v.label }),
        h('span', { class: 'deal__price', text: v.amount ? money(v.amount) : 'Any' })
      ),
      h('p', { class: 'deal__desc', text: v.note })
    );
    card.addEventListener('click', () => select(v, card));
    return card;
  });
  cards.forEach((c) => grid.append(c));

  function select(v, card) {
    chosen = v;
    cards.forEach((c) => { c.style.borderColor = ''; c.setAttribute('aria-pressed', 'false'); });
    card.style.borderColor = 'var(--neon)';
    card.setAttribute('aria-pressed', 'true');
    amountField.style.display = v.amount ? 'none' : 'grid';
    summary.textContent = v.amount ? 'Gift: ' + v.label + ' · ' + money(v.amount) : 'Gift: choose your own amount';
  }

  /* ---- Form ---------------------------------------------------------- */
  const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
  const inp = (name, attrs) => h('input', Object.assign({ name, required: true }, attrs || {}));

  const amountInput = inp('amount', { type: 'number', min: '10', step: '5', placeholder: 'e.g. 40', required: false });
  const amountField = field('Amount (NZD)', amountInput);
  amountField.style.display = 'none';

  const summary = h('p', { class: 'form__note', text: 'Gift: ' + chosen.label + ' · ' + money(chosen.amount) });

  const form = h('form', { class: 'form', novalidate: true },
    h('h3', { class: 'body-h', style: 'font-size:1.3rem', text: 'Send a gift of fright' }),
    summary,
    h('div', { class: 'field field--row' },
      field('To (name)', inp('to', { type: 'text', autocomplete: 'name', placeholder: 'Who it haunts' })),
      field('From (name)', inp('from', { type: 'text', autocomplete: 'name', placeholder: 'Your name' }))
    ),
    field('Their email', inp('email', { type: 'email', autocomplete: 'email', placeholder: 'name@example.com' })),
    amountField,
    field('Message (optional)', h('textarea', { name: 'message', required: false, placeholder: 'Boo! Hope you survive hole 13.' })),
    h('button', { class: 'btn btn--primary btn--block', type: 'submit', text: 'Buy voucher (demo)' }),
    h('p', { class: 'form__note', text: 'Demo mock: no real payment is taken and nothing is emailed.' })
  );
  formWrap.append(form);
  select(chosen, cards[0]);

  // Fallback code generator for the rare case the store is unavailable.
  function fallbackCode() {
    const alpha = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += alpha[Math.floor(Math.random() * alpha.length)];
    return 'WH-' + s;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const amount = chosen.amount || Number(amountInput.value) || 0;
    if (!chosen.amount && amount < 10) { amountInput.focus(); return; }
    const to = form.querySelector('[name=to]').value.trim();
    // Persist the issued voucher demo-side; the code comes back from the store.
    const rec = window.WHStore
      ? window.WHStore.addVoucher({ label: chosen.label, amount_cents: amount * 100, amount, to, from: form.querySelector('[name=from]').value.trim(), email: form.querySelector('[name=email]').value.trim(), message: form.querySelector('[name=message]').value.trim() })
      : { code: fallbackCode() };

    const ok = h('div', { class: 'form-ok' },
      h('h3', { text: 'Voucher conjured 🎃' }),
      h('p', { class: 'muted', text: 'Share this code — it is redeemable at either site:' }),
      h('p', { class: 'voucher-code', text: rec.code }),
      h('p', { class: 'muted', text: 'Worth ' + money(amount) + (to ? ' · for ' + to : '') + '. Saved to the Back Office.' }),
      h('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Buy another', onclick: () => { formWrap.replaceChildren(form); form.reset(); select(WH.vouchers[0], cards[0]); } })
    );
    formWrap.replaceChildren(ok);
  });

  if (WH.markReveals) WH.markReveals();
})();
