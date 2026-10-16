// Pure theme checks shared by scripts/theme-contrast.mjs, scripts/check.mjs
// and tests: token parsing, WCAG contrast, CIE76 deltaE, base.css lint.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

export const REQUIRED_TOKENS = [
  '--color-bg', '--color-surface', '--color-text', '--color-text-muted', '--color-primary', '--color-on-primary', '--color-primary-text',
  '--color-accent', '--color-danger', '--color-on-danger', '--color-border', '--color-focus', '--color-attention', '--color-on-attention',
  '--radius-sm', '--radius-md', '--radius-lg', '--radius-pill', '--shadow-1', '--shadow-2', '--shadow-pressed',
  '--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--text-base', '--text-lg', '--text-xl',
  '--font-body', '--font-display', '--dur-fast', '--dur-med', '--dur-slow', '--ease', '--press-depth',
];

// [foreground, background] pairs that text is actually drawn in.
export const CONTRAST_PAIRS = [
  ['--color-text', '--color-bg'], ['--color-text', '--color-surface'], ['--color-text-muted', '--color-bg'], ['--color-text-muted', '--color-surface'],
  ['--color-on-primary', '--color-primary'], ['--color-primary-text', '--color-bg'], ['--color-primary-text', '--color-surface'],
  ['--color-danger', '--color-surface'], ['--color-on-danger', '--color-danger'], ['--color-on-attention', '--color-attention'],
];

export function parseTokens(css) {
  const out = {};
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
};
const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export const luminance = (hex) => { const [r, g, b] = hexToRgb(hex).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export function contrast(a, b) { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); }

export function deltaE(hexA, hexB) {
  const lab = (hex) => {
    const [r, g, b] = hexToRgb(hex).map(lin);
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, y = 0.2126 * r + 0.7152 * g + 0.0722 * b, z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
  };
  const [a, b] = [lab(hexA), lab(hexB)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function checkTheme(tokensCss) {
  const t = parseTokens(tokensCss);
  const problems = REQUIRED_TOKENS.filter((k) => !(k in t)).map((k) => `missing token ${k}`);
  for (const [fg, bg] of CONTRAST_PAIRS) {
    if (!/^#[0-9a-f]{3,6}$/i.test(t[fg] ?? '') || !/^#[0-9a-f]{3,6}$/i.test(t[bg] ?? '')) { problems.push(`contrast pair ${fg}/${bg} must be hex colours`); continue; }
    const ratio = contrast(t[fg], t[bg]);
    if (ratio < 4.5) problems.push(`${fg} on ${bg} is ${ratio.toFixed(2)}:1 (< 4.5:1)`);
  }
  return problems;
}

export function venueThemes(root) {
  const dir = path.join(root, 'venues');
  return readdirSync(dir).filter((d) => !d.startsWith('_') && existsSync(path.join(dir, d, 'theme', 'tokens.css'))).map((slug) => ({
    slug,
    tokens: parseTokens(readFileSync(path.join(dir, slug, 'theme', 'tokens.css'), 'utf8')),
    css: readFileSync(path.join(dir, slug, 'theme', 'tokens.css'), 'utf8'),
    meta: existsSync(path.join(dir, slug, 'theme', 'theme.json')) ? JSON.parse(readFileSync(path.join(dir, slug, 'theme', 'theme.json'), 'utf8')) : {},
  }));
}

const firstFamily = (stack) => stack.split(',')[0].trim().replace(/["']/g, '').toLowerCase();

// Anti-sameness: no two venues share a display font or a near-identical primary.
// Identity fields every venue must declare in theme.json, each unique per venue.
export const IDENTITY_FIELDS = ['concept', 'layout', 'signature', 'motion'];

export function checkSameness(themes) {
  const problems = [];
  for (const t of themes) {
    for (const f of IDENTITY_FIELDS) if (t.meta && !String(t.meta[f] ?? '').trim()) problems.push(`${t.slug}: theme.json is missing "${f}"`);
  }
  for (let i = 0; i < themes.length; i += 1) {
    for (let j = i + 1; j < themes.length; j += 1) {
      const [a, b] = [themes[i], themes[j]];
      if (firstFamily(a.tokens['--font-display']) === firstFamily(b.tokens['--font-display'])) problems.push(`${a.slug} and ${b.slug} share display font "${firstFamily(a.tokens['--font-display'])}"`);
      for (const f of IDENTITY_FIELDS) {
        const [x, y] = [a.meta?.[f], b.meta?.[f]];
        if (x && y && String(x).trim().toLowerCase() === String(y).trim().toLowerCase()) problems.push(`${a.slug} and ${b.slug} share ${f} "${x}"`);
      }
      if (deltaE(a.tokens['--color-bg'], b.tokens['--color-bg']) < 6 && deltaE(a.tokens['--color-accent'], b.tokens['--color-accent']) < 10) problems.push(`${a.slug} and ${b.slug} have near-identical background and accent`);
      const de = deltaE(a.tokens['--color-primary'], b.tokens['--color-primary']);
      if (de < 10) problems.push(`${a.slug} and ${b.slug} primary colours are near-identical (deltaE ${de.toFixed(1)} < 10)`);
    }
  }
  return problems;
}

// base.css must consume tokens only: no hex colours, no raw ms durations.
export function lintBaseCss(css) {
  const problems = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/#[0-9a-fA-F]{3,8}\b/.test(stripped)) problems.push('base.css contains a hex colour literal');
  if (/\b\d+(\.\d+)?ms\b/.test(stripped)) problems.push('base.css contains a raw ms duration');
  if (/\b(?:rgb|rgba|hsl|hsla)\(/.test(stripped)) problems.push('base.css contains a colour function literal');
  return problems;
}
