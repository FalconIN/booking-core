// Placeholder shaped like the content it stands in for. `shape` is a list of
// row heights in rem; aria-busy tells assistive tech content is coming.
export function skeleton(shape = [2, 2, 2]) {
  const box = document.createElement('div');
  box.className = 'skeleton';
  box.setAttribute('aria-busy', 'true');
  for (const rem of shape) {
    const row = document.createElement('div');
    row.className = 'skeleton-row';
    row.style.height = `${rem}rem`;
    box.append(row);
  }
  return box;
}
