import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { venueThemes, checkTheme, checkSameness, lintBaseCss, contrast, deltaE } from '../../scripts/lib/theme-checks.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

describe('theme system', () => {
  test('every venue theme defines all tokens and passes WCAG 4.5:1 contrast', () => {
    const themes = venueThemes(root);
    assert.ok(themes.length >= 2);
    for (const t of themes) assert.deepEqual(checkTheme(t.css), [], t.slug);
  });

  test('anti-sameness: venues do not share a display font or a near-identical primary', () => {
    assert.deepEqual(checkSameness(venueThemes(root)), []);
  });

  test('anti-sameness check actually fails on duplicates', () => {
    const t = venueThemes(root)[0];
    assert.ok(checkSameness([t, { ...t, slug: 'copy' }]).length >= 2);
  });

  test('contrast + deltaE math sanity', () => {
    assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 0.01);
    assert.ok(deltaE('#ff0000', '#ff0000') < 0.001);
    assert.ok(checkTheme(':root{--color-text:#777777;--color-bg:#888888;}').some((p) => /< 4.5/.test(p)));
  });

  test('base.css is token-only: no hex colours or raw ms values (and the lint catches them)', () => {
    assert.deepEqual(lintBaseCss(readFileSync(new URL('../../core/web/base.css', import.meta.url), 'utf8')), []);
    assert.equal(lintBaseCss('a{color:#fff;transition:100ms}').length, 2);
  });
});
