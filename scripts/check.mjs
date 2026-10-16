#!/usr/bin/env node
// `npm run check`: runs in order per BUILD.md section 12. Grows across
// phases — Phase 1 wires up syntax checking, config validation of every
// venue, and the test suite. Later phases add: grep-based rule tests
// (no-venue-names-in-core, no-hardcoded-hosts, SQL-parameterised-only,
// base.css token-only), theme contrast, npm audit, bundle checks.

import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadVenueConfig } from '../core/lib/config.js';

let failed = false;

function section(title, fn) {
  console.log(`\n=== ${title} ===`);
  try {
    fn();
  } catch (err) {
    console.error(`FAILED: ${err.message}`);
    failed = true;
  }
}

function allJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'node_modules') continue;
      out.push(...allJsFiles(full));
    } else if (entry.endsWith('.js') || entry.endsWith('.mjs')) {
      out.push(full);
    }
  }
  return out;
}

section('syntax check (core/, scripts/)', () => {
  const files = [...allJsFiles(path.join(process.cwd(), 'core')), ...allJsFiles(path.join(process.cwd(), 'scripts'))];
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  console.log(`checked ${files.length} files`);
});

section('config validation of every venue', () => {
  const venuesDir = path.join(process.cwd(), 'venues');
  const slugs = readdirSync(venuesDir).filter((s) => !s.startsWith('.'));
  // _template is scaffold source, not a deployable venue (D.. see venue.json
  // itself) — its slug deliberately fails the real-venue slug pattern.
  const deployable = slugs.filter((s) => s !== '_template');
  for (const slug of deployable) {
    const { configHash } = loadVenueConfig(slug);
    console.log(`  ${slug}: OK (${configHash.slice(0, 8)})`);
  }
});

section('npm audit --omit=dev (fails on high or critical)', () => {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    execFileSync(npm, ['audit', '--omit=dev', '--audit-level=high'], { stdio: 'pipe', shell: process.platform === 'win32' });
    console.log('  no high or critical advisories in production dependencies');
  } catch (err) {
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    // An unreachable registry is not a vulnerability; report it, do not fail the build offline.
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|audit endpoint returned an error/i.test(out)) console.warn('  WARNING: npm audit could not reach the registry; run it before releasing');
    else throw new Error(`npm audit found high/critical advisories:
${out}`);
  }
});

section('test suite (npm test)', () => {
  // Browser tests run serially after the parallel suites: under full CPU contention
  // Chrome's timings are not reliable, and a flaky gate is worse than a slower one.
  execFileSync(process.execPath, ['--env-file=.env', '--test', 'tests/unit/**/*.test.js', 'tests/integration/**/*.test.js', 'tests/regression/**/*.test.js', 'tests/security/**/*.test.js'], { stdio: 'inherit' });
  execFileSync(process.execPath, ['--env-file=.env', '--test', '--test-concurrency=1', 'tests/e2e/**/*.test.js'], { stdio: 'inherit' });
});

if (failed) {
  console.error('\ncheck.mjs: FAILED');
  process.exit(1);
} else {
  console.log('\ncheck.mjs: all checks passed');
}
