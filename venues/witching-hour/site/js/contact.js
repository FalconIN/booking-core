/* Contact + Corporate Ghouls enquiry form. The submit here is a DEMO stub that
   shows an inline confirmation. A later scope area wires submit() to a
   venue-layer enquiry store so it lands in the admin inbox (new/quoted/
   confirmed) per the brief. Fields match the brief's corporate enquiry. */
(function () {
  const WH = window.WH;
  const h = WH.h;

  const wrap = document.getElementById('enquiryForm');
  if (!wrap) return;

  const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
  const inp = (name, attrs) => h('input', Object.assign({ name, required: true }, attrs || {}));

  const locationSel = h('select', { name: 'location', required: true },
    h('option', { value: '', text: 'Choose a site…' }),
    h('option', { value: 'brewtown', text: 'Haunting Hutt — Brewtown, Upper Hutt' }),
    h('option', { value: 'wgtn_city', text: 'Scary City — Te Aro, Wellington' }),
    h('option', { value: 'either', text: 'Either / not sure yet' })
  );
  const hireSel = h('select', { name: 'hire', required: true },
    h('option', { value: '', text: 'Choose…' }),
    h('option', { value: 'course_drink', text: 'Course + drink per head' }),
    h('option', { value: 'whole_venue', text: 'Whole-venue hire (after close)' })
  );

  const form = h('form', { class: 'form', novalidate: true },
    h('h3', { class: 'body-h', style: 'font-size:1.35rem', text: 'Corporate Ghouls enquiry' }),
    h('p', { class: 'form__note', text: 'Tell us the basics and we will quote you. Every enquiry is reviewed by a human ghoul.' }),
    h('div', { class: 'field field--row' },
      field('Your name', inp('name', { type: 'text', autocomplete: 'name' })),
      field('Company', inp('company', { type: 'text', required: false, placeholder: 'Optional' }))
    ),
    h('div', { class: 'field field--row' },
      field('Email', inp('email', { type: 'email', autocomplete: 'email' })),
      field('Phone', inp('phone', { type: 'tel', required: false, autocomplete: 'tel', placeholder: 'Optional' }))
    ),
    h('div', { class: 'field field--row' },
      field('Preferred site', locationSel),
      field('Preferred date(s)', inp('dates', { type: 'text', placeholder: 'e.g. Fri 31 Oct, evening' }))
    ),
    h('div', { class: 'field field--row' },
      field('Group size', inp('group', { type: 'number', min: '1', max: '200', placeholder: 'How many?' })),
      field('Hire type', hireSel)
    ),
    field('Drinks / food wanted', inp('catering', { type: 'text', required: false, placeholder: 'e.g. welcome cocktail + pizzas' })),
    field('Message', h('textarea', { name: 'message', required: false, placeholder: 'Anything else we should know? How brave is your team?' })),
    h('button', { class: 'btn btn--primary btn--block', type: 'submit', text: 'Send enquiry (demo)' }),
    h('p', { class: 'form__note', text: 'Demo mock: nothing is emailed. In the real build this lands in the venue’s enquiry inbox.' })
  );
  wrap.append(form);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = form.querySelector('[name=name]').value.trim();
    const email = form.querySelector('[name=email]').value.trim();
    const loc = locationSel.value;
    if (!name || !email || !loc) {
      (!name ? form.querySelector('[name=name]') : !email ? form.querySelector('[name=email]') : locationSel).focus();
      return;
    }
    const ok = h('div', { class: 'form-ok' },
      h('h3', { text: 'Enquiry received 👻' }),
      h('p', { class: 'muted', text: 'Thanks ' + name + ' — a ghoul will be in touch at ' + email + '. We usually reply within one working day.' }),
      h('p', { class: 'form__note', text: 'Demo: in the live system this would appear in the admin enquiry inbox marked “new”.' })
    );
    wrap.replaceChildren(ok);
  });

  if (WH.markReveals) WH.markReveals();
})();
