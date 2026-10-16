// Dialog-based lightbox: Esc closes (native), arrow keys navigate, focus is
// returned to the opener, swipe on touch.
export function lightbox(images) {
  const dlg = document.createElement('dialog');
  dlg.className = 'lightbox';
  dlg.setAttribute('aria-label', 'Photo viewer');
  const img = document.createElement('img');
  const close = Object.assign(document.createElement('button'), { textContent: 'Close', type: 'button' });
  const prev = Object.assign(document.createElement('button'), { textContent: 'Previous', type: 'button' });
  const next = Object.assign(document.createElement('button'), { textContent: 'Next', type: 'button' });
  dlg.append(img, prev, next, close);
  document.body.append(dlg);
  let i = 0;
  let opener = null;
  const go = (d) => { i = (i + d + images.length) % images.length; img.src = images[i].src; img.alt = images[i].alt ?? ''; };
  prev.onclick = () => go(-1);
  next.onclick = () => go(1);
  close.onclick = () => dlg.close();
  dlg.addEventListener('close', () => opener?.focus());
  dlg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); });
  let x0 = null;
  dlg.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  dlg.addEventListener('touchend', (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); x0 = null; });
  return { open(index, from) { opener = from ?? document.activeElement; i = index; go(0); dlg.showModal(); } };
}
