#!/usr/bin/env node
// Builds a deployable tarball: core plus ONLY the named venue's folder. No
// other venue's config or theme, no reference folder, no tests, no build
// briefs or status docs (they name other venues). Usage:
//   node scripts/bundle.mjs --venue=<slug> [--ref=<git tag/commit>] [--repo=<dir>] [--out=<file.tgz>]
// Without --ref the tracked files of the working tree are bundled.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// GNU tar reads "C:\..." as host:path on Windows; --force-local fixes that.
export const tarPath = (p) => p.replaceAll('\\', '/');
export const TAR_LOCAL = process.platform === 'win32' ? ['--force-local'] : [];

// Paths never shipped to a venue host.
export const EXCLUDED_PREFIXES = ['tests/', 'reference/', 'docs/', '.github/', 'backups/'];
export const EXCLUDED_FILES = ['BUILD.md', 'SPEC.md', 'ARCHITECTURE.md', 'DECISIONS.md', 'STATUS.md', '.env', 'docker-compose.yml'];

export function shouldInclude(file, venue) {
  const f = file.replace(/\\/g, '/');
  if (EXCLUDED_FILES.includes(f) || EXCLUDED_PREFIXES.some((p) => f.startsWith(p))) return false;
  if (f.startsWith('node_modules/')) return false;
  const m = /^venues\/([^/]+)\//.exec(f);
  if (m) return m[1] === venue;
  return true;
}

export function buildBundle({ venue, ref = null, repo = process.cwd(), out }) {
  if (!/^[a-z][a-z0-9_-]*$/.test(venue) || venue.startsWith('_')) throw new Error(`invalid venue slug "${venue}"`);
  if (!existsSync(path.join(repo, 'venues', venue, 'venue.json')) && !ref) throw new Error(`venues/${venue}/venue.json not found`);
  const stage = mkdtempSync(path.join(tmpdir(), 'bundle-'));
  try {
    if (ref) {
      // Tag-based release: contents come from git, not from whatever is on disk.
      const tarFile = path.join(stage, 'src.tar');
      execFileSync('git', ['-C', repo, 'archive', '--format=tar', `--output=${tarFile}`, ref]);
      const src = path.join(stage, 'src');
      mkdirSync(src);
      execFileSync('tar', [...TAR_LOCAL, '-xf', tarPath(tarFile), '-C', tarPath(src)]);
      rmSync(tarFile);
      return pack(src, venue, out, stage);
    }
    const files = execFileSync('git', ['-C', repo, 'ls-files', '-z']).toString('utf8').split('\0').filter(Boolean);
    const src = path.join(stage, 'src');
    for (const f of files) {
      if (!shouldInclude(f, venue) || !existsSync(path.join(repo, f))) continue;
      mkdirSync(path.dirname(path.join(src, f)), { recursive: true });
      cpSync(path.join(repo, f), path.join(src, f));
    }
    return pack(src, venue, out, stage);
  } catch (err) {
    rmSync(stage, { recursive: true, force: true });
    throw err;
  }
}

function pack(src, venue, out, stage) {
  // When bundling from a git ref, filter after extraction.
  prune(src, venue);
  writeFileSync(path.join(src, 'BUNDLE.json'), `${JSON.stringify({ venue, builtAt: new Date().toISOString() }, null, 2)}\n`);
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  execFileSync('tar', [...TAR_LOCAL, '-czf', tarPath(path.resolve(out)), '-C', tarPath(src), '.']);
  rmSync(stage, { recursive: true, force: true });
  return path.resolve(out);
}

function prune(src, venue) {
  for (const p of [...EXCLUDED_PREFIXES, ...EXCLUDED_FILES]) rmSync(path.join(src, p), { recursive: true, force: true });
  const venuesDir = path.join(src, 'venues');
  if (existsSync(venuesDir)) {
    for (const entry of readdirSync(venuesDir)) if (entry !== venue) rmSync(path.join(venuesDir, entry), { recursive: true, force: true });
  }
  if (!existsSync(path.join(venuesDir, venue, 'venue.json'))) throw new Error(`venues/${venue}/venue.json missing from the bundle source`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.join('=') || true]; }));
  if (!args.venue || args.venue === true) { console.error('usage: node scripts/bundle.mjs --venue=<slug> [--ref=<tag>] [--repo=<dir>] [--out=<file>]'); process.exit(2); }
  const out = args.out && args.out !== true ? args.out : `dist/${args.venue}.tgz`;
  console.log(buildBundle({ venue: args.venue, ref: args.ref && args.ref !== true ? args.ref : null, repo: args.repo && args.repo !== true ? args.repo : process.cwd(), out }));
}
