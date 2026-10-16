// Bug 17 (hardware failure forced an emergency migration): no hard-coded hosts
// or IPs. Hosts come from env/config so a venue can move machines by editing
// its .env. Loopback is the only literal allowed (health checks on the same box).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SCAN = ['core', 'scripts', 'ecosystem.config.cjs'];
const SKIP_DIRS = new Set(['node_modules', 'assets', 'samples']);
// Third-party endpoints the browser must load by design (checked against the CSP in server.js).
const ALLOWED_URL_HOSTS = ['js.stripe.com', 'www.gstatic.com', 'api.stripe.com', 'identitytoolkit.googleapis.com', 'www.w3.org', 'docs.stripe.com', 'fonts.gstatic.com'];

function files(p) {
  const full = path.join(root, p);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full).flatMap((e) => (SKIP_DIRS.has(e) ? [] : files(path.join(p, e))));
}

test('no-hardcoded-hosts: no IPv4 literals other than loopback, no URL hosts other than the allowlist', () => {
  const offenders = [];
  for (const f of SCAN.flatMap(files).filter((x) => /\.(js|mjs|cjs|sh|html|css)$/.test(x))) {
    const text = readFileSync(f, 'utf8');
    const rel = path.relative(root, f);
    for (const m of text.matchAll(/\b(\d{1,3}\.){3}\d{1,3}\b/g)) {
      if (['127.0.0.1', '0.0.0.0'].includes(m[0])) continue;
      if (/\d{4}\.\d{1,3}\.\d{1,3}\.\d/.test(text.slice(Math.max(0, m.index - 6), m.index + m[0].length))) continue; // version-like
      offenders.push(`${rel}: ${m[0]}`);
    }
    for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
      const host = m[1].toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || ALLOWED_URL_HOSTS.includes(host) || host.endsWith('.firebaseio.com') || host.endsWith('example.com') || host.endsWith('example.invalid')) continue;
      offenders.push(`${rel}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});
