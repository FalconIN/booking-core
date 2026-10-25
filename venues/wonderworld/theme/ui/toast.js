// Polite, auto-dismissing status message. Uses a single aria-live region.
let region;
export function toast(message, { kind = 'info', ms = 4000 } = {}) {
  if (!region) {
    region = document.createElement('div');
    region.className = 'toast-region';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.append(region);
  }
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.textContent = message;
  region.append(t);
  setTimeout(() => t.remove(), ms);
}
