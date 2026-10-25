// Animates a displayed price toward the server's quote. The number shown is
// always the server's final value; the tween is cosmetic and capped at 300ms.
export function createPriceTicker(el, format) {
  let current = 0;
  let raf = 0;
  return (targetCents) => {
    cancelAnimationFrame(raf);
    el.dataset.cents = String(targetCents);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { current = targetCents; el.textContent = format(targetCents); return; }
    const from = current;
    const start = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - start) / 300);
      current = Math.round(from + (targetCents - from) * k);
      el.textContent = format(current);
      if (k < 1) raf = requestAnimationFrame(step); else el.textContent = format(targetCents);
    };
    raf = requestAnimationFrame(step);
  };
}
