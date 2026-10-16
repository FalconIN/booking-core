// Hard rule: core is identical for every venue. No venue's name or slug may
// appear in core/ or in the ops scripts; venue specifics live under venues/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const venues = readdirSync(path.join(root, 'venues')).filter((v) => !v.startsWith('_'));

function files(p) {
  const full = path.join(root, p);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full).flatMap((e) => (['node_modules', 'assets', 'samples'].includes(e) ? [] : files(path.join(p, e))));
}

test('no-venue-names-in-core', () => {
  const words = venues.flatMap((v) => [v, ...JSON.parse(readFileSync(path.join(root, 'venues', v, 'venue.json'), 'utf8')).venue.name.split(/\s+/).filter((w) => w.length > 4)]);
  const offenders = [];
  for (const f of ['core', 'scripts', 'ecosystem.config.cjs'].flatMap(files).filter((x) => /\.(js|mjs|cjs|sh|html|css|json)$/.test(x))) {
    const text = readFileSync(f, 'utf8');
    for (const w of new Set(words)) if (new RegExp(`\\b${w}\\b`, 'i').test(text)) offenders.push(`${path.relative(root, f)} mentions "${w}"`);
  }
  assert.deepEqual(offenders, []);
});
