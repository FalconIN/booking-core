// Grep-style rule tests from BUILD.md section 10 / 12: SQL is parameterised
// only, frontend never builds HTML from data, every route string is bounded,
// no secrets are committed, logs redact.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { Writable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../../core/lib/log.js';
import { scanText, scanRepo } from '../../scripts/lib/secret-scan.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function files(rel, exts) {
  const full = path.join(root, rel);
  if (statSync(full).isFile()) return exts.some((e) => full.endsWith(e)) ? [full] : [];
  return readdirSync(full).flatMap((e) => (['node_modules', 'assets'].includes(e) ? [] : files(path.join(rel, e), exts)));
}

describe('SQL is parameterised only', () => {
  // Interpolated fragments that are proven safe: built from fixed strings or whitelisted identifiers, never from request data.
  const SAFE = [/^where$/, /^dateTrunc$/, /^BOOKING_SORT_COLUMNS\[sort\]$/, /^dir === 'asc' \? 'ASC' : 'DESC'$/, /^params\.length( - 1)?$/, /^conditions\.join\(' AND '\)$/];
  test('no value is interpolated into a SQL template literal except the reviewed, whitelisted fragments', () => {
    const offenders = [];
    for (const f of files('core', ['.js']).filter((x) => !x.includes(`${path.sep}web${path.sep}`))) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/`([^`]*)`/g)) {
        const body = m[1];
        if (!/\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b[\s\S]*\b(FROM|SET|VALUES|WHERE)\b/.test(body)) continue;
        for (const e of body.matchAll(/\$\{([^}]*)\}/g)) {
          if (/^\$/.test(body.slice(e.index - 1, e.index))) continue; // `$${n}` is a placeholder number, not a value
          if (!SAFE.some((re) => re.test(e[1].trim()))) offenders.push(`${path.relative(root, f)}: \${${e[1]}}`);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  test('the rule catches a planted injection', () => {
    const planted = 'db.query(`SELECT * FROM bookings WHERE ref = \'${req.query.ref}\'`)';
    const body = /`([^`]*)`/.exec(planted)[1];
    assert.ok(/\$\{req\.query\.ref\}/.test(body) && !SAFE.some((re) => re.test('req.query.ref')));
  });
});

describe('frontend never turns data into markup', () => {
  test('no innerHTML/outerHTML/insertAdjacentHTML/document.write/eval, no inline event handlers, no target=_blank without noopener', () => {
    const offenders = [];
    const targets = [...files('core/web', ['.js', '.html']), ...files('venues', ['.js', '.html'])];
    for (const f of targets) {
      const text = readFileSync(f, 'utf8');
      const rel = path.relative(root, f);
      if (/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write\(|\beval\(|new Function\(/.test(text)) offenders.push(`${rel}: dynamic HTML or eval`);
      if (/\son(click|load|error|submit|mouseover)\s*=\s*["']/i.test(text) && f.endsWith('.html')) offenders.push(`${rel}: inline event handler`);
      if (f.endsWith('.html') && /<script(?![^>]*\bsrc=)[^>]*>/i.test(text)) offenders.push(`${rel}: inline script`);
      for (const m of text.matchAll(/<a\b[^>]*target="_blank"[^>]*>/gi)) if (!/rel="[^"]*noopener/.test(m[0])) offenders.push(`${rel}: target=_blank without rel=noopener`);
    }
    assert.deepEqual(offenders, []);
  });
});

// Reads the `.method(...)` chain that follows a z.string() with balanced parentheses.
function chainAfter(text, start) {
  const methods = [];
  let i = start;
  while (text[i] === '.') {
    const m = /^\.(\w+)\(/.exec(text.slice(i));
    if (!m) break;
    let depth = 1;
    let j = i + m[0].length;
    while (j < text.length && depth > 0) { if (text[j] === '(') depth += 1; else if (text[j] === ')') depth -= 1; j += 1; }
    methods.push(m[1]);
    i = j;
  }
  return methods;
}

describe('route inputs are bounded', () => {
  test('every z.string() in a route schema has a max length, length, uuid, email, url, regex or datetime', () => {
    const offenders = [];
    for (const f of files('core/api/routes', ['.js'])) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/z\.string\(\)/g)) {
        const chain = chainAfter(text, m.index + m[0].length);
        if (!chain.some((c) => ['max', 'length', 'uuid', 'email', 'url', 'regex', 'datetime'].includes(c))) {
          const line = text.slice(0, m.index).split('\n').length;
          offenders.push(`${path.relative(root, f)}:${line} z.string().${chain.join('().')}()`);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });
});

describe('secrets', () => {
  test('the scanner recognises each secret shape and ignores documented placeholders', () => {
    const fake = (parts) => parts.join('');
    assert.equal(scanText(`key = "${fake(['sk', '_live_', 'abcdefghij1234567890'])}"`).length, 1);
    assert.equal(scanText(fake(['-----BEGIN ', 'PRIVATE KEY-----'])).length, 1);
    assert.equal(scanText(`DATABASE_URL=${fake(['postgres', '://app:', 'Zq83kd02Lm@db'])}`).length, 1);
    assert.equal(scanText('DATABASE_URL=postgres://app:CHANGE_ME@localhost/db').length, 0);
    assert.equal(scanText('STRIPE_SECRET_KEY=').length, 0);
  });

  test('no likely secret is committed or sitting untracked in the repo', () => {
    assert.deepEqual(scanRepo(root), []);
  });

  test('.env is git-ignored from the first commit', () => {
    assert.match(readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\.env$/m);
  });
});

describe('logging redaction', () => {
  test('tokens, Authorization headers, emails, phones and client secrets never reach the log line', () => {
    const out = [];
    const logger = createLogger({ level: 'info', destination: new Writable({ write(chunk, _e, cb) { out.push(chunk.toString()); cb(); } }) });
    logger.info({ req: { headers: { authorization: 'Bearer abc.def.ghi', cookie: 'sid=1' } }, user: { email: 'a@b.example', phone: '+64211234567', token: 'tok-123', client_secret: 'pi_secret_zzz' } }, 'request');
    const text = out.join('');
    assert.ok(text.includes('request'), 'the line was written');
    for (const leaked of ['abc.def.ghi', 'sid=1', 'a@b.example', '+64211234567', 'tok-123', 'pi_secret_zzz']) assert.ok(!text.includes(leaked), `leaked ${leaked}`);
    assert.match(text, /\[redacted\]/);
  });
});
