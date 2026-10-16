// Wonder World site: live packages + next-available from core, the play map,
// the ball-pit trail (signature interaction), gallery lightbox, FAQ accordion,
// scroll reveal, sticky mobile CTA. Every motion has a reduced-motion version.
import { h } from '/core-web/ui/dom.js';
import { revealOnScroll } from '/core-web/ui/reveal.js';
import { skeleton } from '/core-web/ui/skeleton.js';
import { lightbox } from '/core-web/ui/lightbox.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const money = (c) => `$${(c / 100).toFixed(0) === (c / 100).toString() ? (c / 100).toFixed(0) : (c / 100).toFixed(2)}`;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---- First-load screen: only on first visit this session, capped at 1.2s ----
const loader = document.getElementById('loader');
try {
  if (sessionStorage.getItem('wwSeen')) loader.remove();
  else {
    sessionStorage.setItem('wwSeen', '1');
    Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1200))]).then(() => {
      loader.classList.add('is-done');
      setTimeout(() => loader.remove(), 400);
    });
  }
} catch { loader.remove(); }

// ---- Ball-pit trail: tap or move over the hero to drop clay balls --------------
const hero = document.getElementById('hero');
const trail = document.getElementById('trail');
const MAX_BALLS = 40;
let lastDrop = 0;
function dropBall(x, y) {
  if (reduced || trail.childElementCount >= MAX_BALLS) return;
  const colors = [css('--ww-coral'), css('--ww-mint'), css('--ww-lemon'), css('--ww-lavender')];
  const ball = h('span', { class: 'ball' });
  ball.style.left = `${x}px`;
  ball.style.top = `${y}px`;
  ball.style.background = colors[Math.floor(Math.random() * colors.length)];
  trail.append(ball);
  const floor = hero.clientHeight - y - 28 - Math.random() * 16;
  const drift = (Math.random() - 0.5) * 60;
  ball.animate(
    [{ transform: 'translate(0,0)' }, { transform: `translate(${drift * 0.5}px, ${floor}px)`, offset: 0.6 }, { transform: `translate(${drift * 0.75}px, ${floor - 14}px)`, offset: 0.78 }, { transform: `translate(${drift}px, ${floor}px)` }],
    { duration: 900, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' }
  ).finished.then(() => setTimeout(() => ball.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 600, fill: 'forwards' }).finished.then(() => ball.remove()), 6000));
}
hero.addEventListener('pointermove', (e) => {
  const now = performance.now();
  if (now - lastDrop < 90) return;
  lastDrop = now;
  const r = hero.getBoundingClientRect();
  dropBall(e.clientX - r.left, e.clientY - r.top);
});
hero.addEventListener('pointerdown', (e) => {
  const r = hero.getBoundingClientRect();
  for (let i = 0; i < 3; i += 1) dropBall(e.clientX - r.left + i * 10, e.clientY - r.top);
});

// ---- Live content from core ----------------------------------------------------
const list = document.getElementById('package-list');
list.replaceChildren(skeleton([8]));
const map = document.getElementById('map');
map.replaceChildren(skeleton([6]));

async function load() {
  const [cfg, pk, summary] = await Promise.all([
    fetch('/api/public/config').then((r) => r.json()),
    fetch('/api/public/packages').then((r) => r.json()),
    fetch('/api/public/availability-summary').then((r) => r.json()).catch(() => ({ packages: [] })),
  ]);
  document.getElementById('foot-name').textContent = cfg.venue.name;
  const nextFor = (key) => summary.packages.find((p) => p.packageKey === key)?.next;
  const info = (p) => `${p.duration_min / 60 >= 1 ? `${p.duration_min / 60} hr` : `${p.duration_min} min`} · ${p.guests.min}–${p.guests.max} guests`;
  const priceOf = (p) => (p.pricing.model === 'flat' ? money(p.pricing.flat_cents) : 'See price at booking');
  const nextText = (p) => { const n = nextFor(p.key); return n ? `Next available: ${n.date} at ${n.localStart}` : 'Check dates when you book'; };

  list.replaceChildren(...pk.packages.map((p) => {
    const more = h('div', { id: `more-${p.key}`, hidden: true }, h('p', { class: 'muted' }, info(p)), h('p', {}, nextText(p)));
    const toggle = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': more.id, onclick: () => { const open = toggle.getAttribute('aria-expanded') === 'true'; toggle.setAttribute('aria-expanded', String(!open)); more.hidden = open; } }, "What's included");
    return h('article', { class: 'card pkg' }, h('h3', {}, p.name), h('p', { class: 'price' }, priceOf(p)), h('p', {}, h('span', { class: 'next-badge' }, nextText(p))), toggle, more, h('p', {}, h('a', { class: 'btn btn-primary', href: `/app/?package=${p.key}` }, 'Book this')));
  }));

  map.replaceChildren(...pk.packages.map((p) => {
    const detail = h('span', { class: 'zone-detail', hidden: true }, `${priceOf(p)} · ${info(p)}`);
    const zone = h('button', { class: 'zone', type: 'button', 'aria-expanded': 'false', onclick: () => { const open = zone.getAttribute('aria-expanded') === 'true'; zone.setAttribute('aria-expanded', String(!open)); detail.hidden = open; } }, h('strong', {}, p.name), detail);
    return zone;
  }), h('a', { class: 'btn btn-primary', href: '/app/' }, 'See all dates'));

  // FAQ: only facts that live in this venue's own config, never invented
  const refund = cfg.policies.refund;
  const full = refund.find((r) => r.percent === 100);
  const faqs = [
    ['How long do I have to pay?', `When you pick a time we hold it for ${cfg.payments.hold_minutes} minutes while you pay. The countdown is always on screen.`],
    ['Can I change or cancel my booking?', `You can change it online up to ${cfg.policies.customer_edit_cutoff_hours} hours before. ${full ? `Cancel at least ${Math.round(full.hours_before / 24)} days ahead for a full refund.` : ''} The exact refund is shown before you confirm.`],
    ['Can I pay with Afterpay?', cfg.payments.options.includes('afterpay') ? 'Yes, when your total is within Afterpay’s limits. Otherwise pay by card.' : 'Card payments are accepted.'],
  ];
  const faqEl = document.getElementById('faq-list');
  faqEl.replaceChildren(...faqs.map(([q, a], i) => {
    const panel = h('div', { id: `faq-${i}`, class: 'faq-panel card', hidden: true, role: 'region' }, a);
    const btn = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': panel.id, onclick: () => { const open = btn.getAttribute('aria-expanded') === 'true'; btn.setAttribute('aria-expanded', String(!open)); panel.hidden = open; } }, q);
    return h('div', { class: 'faq-item' }, btn, panel);
  }));

  const c = cfg.venue.contact;
  const real = (v) => v && v !== 'TODO';
  document.getElementById('contact-card').replaceChildren(
    h('p', {}, h('strong', {}, cfg.venue.name)),
    real(c.phone) ? h('p', {}, 'Phone: ', c.phone) : h('p', { class: 'muted' }, 'Contact details coming soon.'),
    ...(real(c.email) ? [h('p', {}, 'Email: ', c.email)] : [])
  );
  revealOnScroll();
}
load().catch(() => { list.replaceChildren(h('p', { class: 'field-error', role: 'alert' }, 'We could not load packages. Please refresh.')); });

// ---- Gallery: placeholder tiles (no stock photos) + shared lightbox ----------
const tints = ['#bfe3f7', '#ffd9cf', '#bfeee6', '#e1d8f7', '#fbe9a3', '#d6ecff'];
const svg = (i) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${tints[i % tints.length]}"/><text x="400" y="310" text-anchor="middle" font-family="sans-serif" font-size="34" fill="#233042">Venue photo ${i + 1} goes here</text></svg>`)}`;
const images = Array.from({ length: 6 }, (_, i) => ({ src: svg(i), alt: `Placeholder for venue photo ${i + 1}` }));
const box = lightbox(images);
document.getElementById('gallery-grid').replaceChildren(...images.map((im, i) => h('button', { class: 'tile', type: 'button', 'aria-label': `Open photo ${i + 1}`, onclick: (e) => box.open(i, e.currentTarget) }, h('img', { src: im.src, alt: '', loading: 'lazy', width: 800, height: 600 }))));

// ---- Sticky "Book now" once the hero has scrolled away ----------------------------
const sticky = document.getElementById('sticky');
new IntersectionObserver(([e]) => sticky.classList.toggle('is-visible', !e.isIntersecting), { threshold: 0 }).observe(hero);
