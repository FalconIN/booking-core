// Accessible disclosure: a real <button aria-expanded aria-controls> per panel.
export function accordion(root) {
  root.querySelectorAll('[data-accordion-trigger]').forEach((btn) => {
    const panel = document.getElementById(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      panel.hidden = open;
    });
  });
}
