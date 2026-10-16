// Scroll-reveal, once per element. Content is visible without JS or motion:
// the hidden state only applies once this script marks the root.
export function revealOnScroll(selector = '[data-reveal]') {
  const els = [...document.querySelectorAll(selector)];
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.documentElement.classList.add('reveal-ready');
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-revealed'); io.unobserve(e.target); }
  }, { threshold: 0.15 });
  els.forEach((el) => io.observe(el));
}
