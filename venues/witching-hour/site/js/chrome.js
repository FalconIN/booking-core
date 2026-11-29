/* The Witching Hour — shared chrome: DOM builder, icon set, header, footer,
   mobile menu, fog/glow atmosphere, loading screen, reveal-on-scroll and
   accordion wiring.

   Nothing here turns data into markup: every node is createElement/createElementNS
   with text and attributes set programmatically (tests/security/static-rules
   "frontend never turns data into markup"). WH.h and WH.icon are the builders
   every page script uses. */
(function () {
  const WH = window.WH;
  const $ = (s, r = document) => r.querySelector(s);

  /* ---- DOM builder --------------------------------------------------- */
  function h(tag, attrs, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    add(n, children);
    return n;
  }
  function add(parent, kids) {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      if (Array.isArray(kid)) add(parent, kid);
      else if (typeof kid === 'string') parent.append(document.createTextNode(kid));
      else parent.append(kid);
    }
  }
  WH.h = h;

  /* ---- Icons (shape specs built with createElementNS) ---------------- */
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    bat: { fill: true, parts: [['path', { d: 'M12 6c1-2 2-3 2-3s0 2 1 2 2-1 3-1c0 2-1 3-1 3s3-1 5 0c-2 1-3 3-3 3s2 0 3 1c-3 1-6 0-8 2-1-1-2-1-2-1s-1 0-2 1c-2-2-5-1-8-2 1-1 3-1 3-1s-1-2-3-3c2-1 5 0 5 0s-1-1-1-3c1 0 2 1 3 1s1-2 1-2 1 1 2 3Z' }]] },
    skull: { parts: [['path', { d: 'M12 3a8 8 0 0 0-5 14v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2a8 8 0 0 0-5-14Z' }], ['circle', { cx: 9, cy: 12, r: 1.6, fill: 'currentColor' }], ['circle', { cx: 15, cy: 12, r: 1.6, fill: 'currentColor' }], ['path', { d: 'M11 20v-2M13 20v-2' }]] },
    ghost: { parts: [['path', { d: 'M5 20V11a7 7 0 0 1 14 0v9l-2.3-1.6L14.5 20l-2.5-1.6L9.5 20l-2.2-1.6Z' }], ['circle', { cx: 9.5, cy: 10, r: 1.1, fill: 'currentColor' }], ['circle', { cx: 14.5, cy: 10, r: 1.1, fill: 'currentColor' }]] },
    pumpkin: { parts: [['path', { d: 'M12 6c-4 0-7 2.7-7 6.5S8 20 12 20s7-3 7-7.5S16 6 12 6Z' }], ['path', { d: 'M12 6V3m-2 3V3.5' }], ['path', { d: 'M9 12l1.5 1.5L9 15M15 12l-1.5 1.5L15 15M11 12.5h2' }]] },
    cocktail: { parts: [['path', { d: 'M5 6h14l-7 7-7-7ZM12 13v6M8 20h8' }]] },
    trophy: { parts: [['path', { d: 'M7 4h10v4a5 5 0 0 1-10 0V4Z' }], ['path', { d: 'M7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3M10 13h4M9 20h6M12 13v3' }]] },
    bolt: { fill: true, parts: [['path', { d: 'M13 2 4 14h6l-1 8 9-12h-6l1-8Z' }]] },
    shoe: { parts: [['path', { d: 'M3 9c3 0 4 2 7 4s5 1 8 2a3 3 0 0 1 2 3H3V9ZM3 13h4' }]] },
    hand: { parts: [['path', { d: 'M8 11V5.5a1.5 1.5 0 0 1 3 0V11m0-1V4.5a1.5 1.5 0 0 1 3 0V11m0-.5V6a1.5 1.5 0 0 1 3 0v7a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.6L6 14a1.5 1.5 0 0 1 2-1.2V11' }]] },
    paw: { fill: true, parts: [['circle', { cx: 7, cy: 9, r: 1.6 }], ['circle', { cx: 11, cy: 7, r: 1.6 }], ['circle', { cx: 15, cy: 7.5, r: 1.6 }], ['circle', { cx: 17.5, cy: 11, r: 1.4 }], ['path', { d: 'M12 11c3 0 5 2 5 4a3 3 0 0 1-3 3c-1 0-1.3-.4-2-.4s-1 .4-2 .4a3 3 0 0 1-3-3c0-2 2-4 5-4Z' }]] },
    fog: { parts: [['path', { d: 'M4 8h13M7 12h13M4 16h11' }]] },
    witch: { parts: [['path', { d: 'M12 4 8 11h8l-4-7ZM5 11h14l-2 3H7l-2-3ZM7 14l-1 5h12l-1-5' }], ['path', { d: 'M19 5l2-1' }]] },
    clock: { parts: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]] },
    pin: { parts: [['path', { d: 'M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11Z' }], ['circle', { cx: 12, cy: 10, r: 2.5 }]] },
    ticket: { parts: [['path', { d: 'M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2 2 2 0 0 0 0 4 2 2 0 0 1-2 2H6a2 2 0 0 1-2-2 2 2 0 0 0 0-4Z' }], ['path', { d: 'M13 6v12' }]] },
    gift: { parts: [['path', { d: 'M4 11h16v9H4zM4 7h16v4H4zM12 7v13M12 7S10 3 8 4s0 3 4 3ZM12 7s2-4 4-3-0 3-4 3Z' }]] },
    arrowR: { parts: [['path', { d: 'M5 12h14M13 6l6 6-6 6' }]] },
    arrowL: { parts: [['path', { d: 'M19 12H5M11 6l-6 6 6 6' }]] },
    instagram: { parts: [['rect', { x: 3, y: 3, width: 18, height: 18, rx: 4 }], ['circle', { cx: 12, cy: 12, r: 4 }], ['circle', { cx: 17.5, cy: 6.5, r: 1, fill: 'currentColor' }]] },
    facebook: { fill: true, parts: [['path', { d: 'M14 9h3V6h-3c-2 0-3 1.3-3 3.3V11H9v3h2v6h3v-6h2.3l.7-3H14V9.5c0-.3.2-.5.5-.5Z' }]] },
    tiktok: { fill: true, parts: [['path', { d: 'M15 3c.3 2.2 1.6 3.8 3.8 4v3c-1.4 0-2.7-.4-3.8-1.1V15a6 6 0 1 1-6-6c.3 0 .7 0 1 .1v3.1A3 3 0 1 0 12 15V3h3Z' }]] },
  };
  function icon(name) {
    const spec = ICONS[name];
    if (!spec) return document.createTextNode('');
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    if (spec.fill) {
      svg.setAttribute('fill', 'currentColor');
    } else {
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.8');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
    }
    for (const [tag, attrs] of spec.parts) {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      svg.append(node);
    }
    return svg;
  }
  WH.icon = icon;

  WH.money = (n) => '$' + n;

  // One colour per location, used consistently everywhere a deal's "where"
  // is shown as a tag (pricing page, homepage featured deals): Haunting Hutt
  // is purple, Scary City is neon, anything playable at both sites is pink —
  // never an arbitrary per-deal colour.
  WH.whereTag = (where) => {
    if (where === 'Both sites') return 'pink';
    if (where === 'Haunting Hutt') return 'purple';
    return ''; // Scary City alone: the base tag style is already neon green
  };

  // Brand wordmark (text, not an image — no logo file to hotlink).
  function brandmark(cls) {
    return h('a', { class: cls || 'brandmark', href: '/', 'aria-label': WH.brand.name + ' home' },
      h('span', { text: 'The Witching' }), h('span', { class: 'dot', text: 'Hour' }));
  }
  WH.brandmark = brandmark;

  // Open at the top on every navigation (no scroll restoration surprises).
  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (e) {}
  function top() { if (!location.hash) { try { window.scrollTo(0, 0); } catch (e) {} } }
  top();
  window.addEventListener('pageshow', top);

  /* ---- Navigation ---------------------------------------------------- */
  const NAV = [
    { label: 'Pricing & Deals', short: 'Deals', href: '/pricing.html', page: 'pricing' },
    { label: 'Locations', short: 'Locations', href: '/locations.html', page: 'locations' },
    { label: 'Vouchers', short: 'Vouchers', href: '/vouchers.html', page: 'vouchers' },
    { label: 'Why Choose Us', short: 'Why Us', href: '/why.html', page: 'why' },
    { label: 'FAQ', short: 'FAQ', href: '/faq.html', page: 'faq' },
    { label: 'Contact', short: 'Contact', href: '/contact.html', page: 'contact' },
  ];
  const current = document.body.dataset.page || '';
  const navLinks = (useShort) => NAV.map((n) =>
    h('a', { href: n.href, text: useShort ? n.short : n.label, 'aria-current': n.page === current ? 'page' : null }));

  /* ---- Header -------------------------------------------------------- */
  const header = $('#site-header');
  if (header) {
    header.className = 'header header--with-nav';
    const ham = h('button', { class: 'hamburger', 'aria-label': 'Open menu', 'aria-expanded': 'false' }, h('span'));
    header.replaceChildren(
      h('div', { class: 'wrap header__bar' },
        brandmark('brandmark'),
        h('nav', { class: 'header__nav', 'aria-label': 'Primary' }, navLinks(true)),
        h('div', { class: 'header__actions' },
          h('a', { class: 'btn btn--primary btn--sm', href: '/app/', text: 'Book a slot' }),
          ham
        )
      )
    );

    const closeBtn = h('button', { class: 'mobile-menu__close', 'aria-label': 'Close menu', text: '×' });
    const menuNav = h('nav', { 'aria-label': 'Mobile' },
      h('a', { href: '/', text: 'Home', 'aria-current': current === 'home' ? 'page' : null }),
      navLinks(false)
    );
    const menu = h('div', { class: 'mobile-menu' },
      h('div', { class: 'mobile-menu__top' }, brandmark('brandmark'), closeBtn),
      menuNav,
      h('a', { class: 'btn btn--primary btn--block', href: '/app/', text: 'Book a slot' }),
      h('div', { class: 'mobile-menu__foot' }, h('p', { text: 'Haunting Hutt · Scary City · Wellington region' }))
    );
    document.body.append(menu);
    const open = () => { menu.classList.add('is-open'); ham.setAttribute('aria-expanded', 'true'); document.body.style.overflow = 'hidden'; };
    const close = () => { menu.classList.remove('is-open'); ham.setAttribute('aria-expanded', 'false'); document.body.style.overflow = ''; };
    ham.addEventListener('click', open);
    closeBtn.addEventListener('click', close);
    menuNav.querySelectorAll('a').forEach((a) => a.addEventListener('click', close));
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  }

  /* ---- Footer -------------------------------------------------------- */
  const footer = $('#site-footer');
  if (footer) {
    footer.className = 'footer';
    const s = WH.brand.socials;
    const social = (href, label, name) => h('a', { href, 'aria-label': label, target: '_blank', rel: 'noopener' }, icon(name));
    const col = (title, items) => h('div', { class: 'footer__col' }, h('h4', { text: title }), h('ul', {}, items.map((i) => h('li', {}, i))));

    footer.replaceChildren(
      h('div', { class: 'wrap' },
        h('div', { class: 'footer__grid' },
          h('div', { class: 'footer__col footer__brand' },
            brandmark('brandmark'),
            h('p', { class: 'muted', style: 'max-width:34ch', text: 'Campy glow-in-the-dark haunted mini golf. Two sites in the Wellington region. Walk-ins welcome, scares guaranteed.' }),
            ...(s.instagram || s.facebook || s.tiktok ? [h('div', { class: 'footer__socials' },
              ...[s.instagram && social(s.instagram, 'Instagram', 'instagram'),
                s.facebook && social(s.facebook, 'Facebook', 'facebook'),
                s.tiktok && social(s.tiktok, 'TikTok', 'tiktok')].filter(Boolean))] : [])
          ),
          col('Play', [
            h('a', { href: '/pricing.html', text: 'Pricing & Deals' }),
            h('a', { href: '/locations.html', text: 'Locations' }),
            h('a', { href: '/app/', text: 'Book a slot' }),
          ]),
          col('More', [
            h('a', { href: '/vouchers.html', text: 'Vouchers' }),
            h('a', { href: '/why.html', text: 'Why Choose Us' }),
            h('a', { href: '/faq.html', text: 'FAQ' }),
            h('a', { href: '/contact.html', text: 'Contact & Corporate' }),
          ]),
          col('Visit', [
            document.createTextNode('Haunting Hutt — Brewtown, Upper Hutt'),
            document.createTextNode('Scary City — Te Aro, Wellington'),
            h('a', { href: 'mailto:' + WH.brand.email, text: WH.brand.email }),
            ...(WH.brand.phone ? [h('a', { href: WH.brand.phoneHref, text: WH.brand.phone })] : []),
          ])
        ),
        h('div', { class: 'footer__bottom' },
          h('span', { class: 'footer__credit', text: 'Demo built by VenueSetup' }),
          h('span', {},
            h('a', { href: '/office.html', text: 'Back Office' }),
            document.createTextNode(' · © The Witching Hour · demo mock · fake data & payments'))
        )
      )
    );
  }

  /* ---- Fog + glow atmosphere ----------------------------------------- */
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    const fx = h('div', { class: 'fx', 'aria-hidden': 'true' },
      h('div', { class: 'fx__fog' }),
      h('div', { class: 'fx__glow fx__glow--a' }),
      h('div', { class: 'fx__glow fx__glow--b' }),
      h('div', { class: 'fx__glow fx__glow--c' })
    );
    // A handful of drifting neon motes.
    for (let i = 0; i < 14; i++) {
      const left = Math.round(Math.random() * 100);
      const dur = 14 + Math.round(Math.random() * 16);
      const delay = -Math.round(Math.random() * dur);
      const size = 2 + Math.round(Math.random() * 3);
      fx.append(h('span', { class: 'mote', style: { left: left + 'vw', bottom: '-10px', width: size + 'px', height: size + 'px', animationDuration: dur + 's', animationDelay: delay + 's' } }));
    }
    document.body.prepend(fx);
  }

  /* ---- Loading screen ------------------------------------------------- */
  const loader = $('#loader');
  if (loader) {
    const done = () => loader.classList.add('is-done');
    if (document.readyState === 'complete') setTimeout(done, 400);
    else window.addEventListener('load', () => setTimeout(done, reduce ? 150 : 650));
    // Safety net: never let the loader trap the page.
    setTimeout(done, 2500);
  }

  /* ---- Reveal on scroll ---------------------------------------------- */
  if (!reduce && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }),
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
    );
    const mark = () => document.querySelectorAll('.reveal:not(.in)').forEach((el) => io.observe(el));
    mark();
    // Safety sweep: a fast or jump scroll can carry an element past the viewport
    // between observer samples, leaving it stuck invisible. Reveal anything at
    // or above the fold so a section can never stay blank after you scroll by.
    let ticking = false;
    const sweep = () => {
      ticking = false;
      document.querySelectorAll('.reveal:not(.in)').forEach((el) => {
        if (el.getBoundingClientRect().top < window.innerHeight * 0.92) { el.classList.add('in'); io.unobserve(el); }
      });
    };
    window.addEventListener('scroll', () => { if (!ticking) { requestAnimationFrame(sweep); ticking = true; } }, { passive: true });
    WH.markReveals = mark;
  } else {
    document.querySelectorAll('.reveal').forEach((el) => el.classList.add('in'));
    WH.markReveals = () => {};
  }

  /* ---- Accordion wiring ---------------------------------------------- */
  WH.initAccordions = function (root) {
    (root || document).querySelectorAll('.acc').forEach((acc) => {
      const q = acc.querySelector('.acc__q');
      const a = acc.querySelector('.acc__a');
      if (!q || !a) return;
      q.addEventListener('click', () => {
        const open = acc.classList.toggle('is-open');
        q.setAttribute('aria-expanded', open ? 'true' : 'false');
        a.style.maxHeight = open ? a.scrollHeight + 'px' : 0;
      });
    });
  };
})();
