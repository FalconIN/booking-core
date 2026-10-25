#!/usr/bin/env node
// `npm run check`: runs in order per BUILD.md section 12. Grows across
// phases: syntax check, config validation of every venue, secret scan,
// npm audit, then the whole test suite (which holds the grep-based rule
// tests, bundle isolation, security suites). Customer-facing design is not
// gated here: it is venue-owned (DECISIONS D11.1).

import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadVenueConfig } from '../core/lib/config.js';
import { scanRepo } from './lib/secret-scan.mjs';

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

section('secret scan (tracked and untracked files, never prints values)', () => {
  const findings = scanRepo(process.cwd());
  if (findings.length) throw new Error(`likely secrets found:\n  ${findings.map((f) => `${f.file}:${f.line} ${f.rule}`).join('\n  ')}`);
  console.log('  no likely secrets');
});

// High/critical advisories that are knowingly accepted, each recorded in
// DECISIONS.md with the reason it cannot be fixed yet. Anything NOT on this
// list still fails the gate, so a newly published high is never silently
// absorbed. Keep this list short and re-check it at every release.
const ACCEPTED_ADVISORIES = {
  'GHSA-mrhx-c7xc-m3w5': 'zod <4.6.6: the only fix is zod 4.x, a major migration of every route schema (DECISIONS D11.2)',
};

section('npm audit --omit=dev (fails on unaccepted high or critical)', () => {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  let report;
  try {
    report = execFileSync(npm, ['audit', '--omit=dev', '--json'], { stdio: 'pipe', shell: process.platform === 'win32' }).toString('utf8');
  } catch (err) {
    // npm audit exits non-zero when it finds anything, so the JSON is on stdout.
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    // An unreachable registry is not a vulnerability; report it, do not fail the build offline.
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|audit endpoint returned an error/i.test(out)) {
      console.warn('  WARNING: npm audit could not reach the registry; run it before releasing');
      return;
    }
    report = String(err.stdout ?? '');
  }

  let parsed;
  try {
    parsed = JSON.parse(report);
  } catch {
    throw new Error(`npm audit did not return parseable JSON:\n${report.slice(0, 2000)}`);
  }

  // Collect every high/critical advisory, by its GHSA id, across all packages.
  const found = new Map(); // ghsa -> "package: title"
  for (const vuln of Object.values(parsed.vulnerabilities ?? {})) {
    for (const via of vuln.via ?? []) {
      if (typeof via !== 'object' || !['high', 'critical'].includes(via.severity)) continue;
      const ghsa = /GHSA-[0-9a-z-]+/i.exec(via.url ?? '')?.[0];
      if (ghsa) found.set(ghsa, `${via.name ?? vuln.name}: ${via.title ?? ''} (${via.url})`);
    }
  }

  const unaccepted = [...found].filter(([ghsa]) => !ACCEPTED_ADVISORIES[ghsa]);
  if (unaccepted.length) {
    throw new Error(`npm audit found unaccepted high/critical advisories:\n  ${unaccepted.map(([g, d]) => `${g} ${d}`).join('\n  ')}`);
  }

  const accepted = [...found].map(([ghsa]) => ghsa);
  if (accepted.length) console.log(`  no unaccepted high/critical advisories (knowingly accepted: ${accepted.join(', ')} — see DECISIONS.md)`);
  else console.log('  no high or critical advisories in production dependencies');

  // A stale entry here is a slow leak: flag any acceptance that no longer applies.
  for (const ghsa of Object.keys(ACCEPTED_ADVISORIES)) {
    if (!found.has(ghsa)) console.warn(`  WARNING: ${ghsa} is on the accepted list but npm audit no longer reports it — remove it from check.mjs and DECISIONS.md`);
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
