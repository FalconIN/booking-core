// A bundle for one venue contains core plus ONLY that venue's folder: no other
// venue's slug (in paths or file contents), no tests, no reference folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildBundle, TAR_LOCAL, tarPath } from '../../scripts/bundle.mjs';

function walk(dir) {
  return readdirSync(dir).flatMap((e) => {
    const full = path.join(dir, e);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test('bundle-contains-no-other-venue', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'bundle-test-'));
  try {
    const venues = readdirSync(new URL('../../venues', import.meta.url)).filter((v) => !v.startsWith('_'));
    assert.ok(venues.length >= 2, 'need at least two venues to prove isolation');
    for (const venue of venues) {
      const out = buildBundle({ venue, out: path.join(tmp, `${venue}.tgz`) });
      const dir = path.join(tmp, `x-${venue}`);
      mkdirSync(dir, { recursive: true });
      execFileSync('tar', [...TAR_LOCAL, '-xzf', tarPath(out), '-C', tarPath(dir)]);
      const files = walk(dir);
      assert.ok(files.some((f) => f.endsWith(path.join('venues', venue, 'venue.json'))), `${venue}/venue.json missing`);
      assert.ok(!files.some((f) => /[\\/](tests|reference)[\\/]/.test(f.slice(dir.length))), 'tests/ or reference/ shipped');
      for (const other of venues.filter((v) => v !== venue)) {
        const needle = new RegExp(other, 'i');
        for (const f of files) {
          assert.ok(!needle.test(f.slice(dir.length)), `bundle for ${venue} has a path naming ${other}: ${f}`);
          if (/\.(png|woff2|tgz)$/.test(f)) continue;
          assert.ok(!needle.test(readFileSync(f, 'utf8')), `bundle for ${venue} mentions ${other} in ${f.slice(dir.length)}`);
        }
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
