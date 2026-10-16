// Likely-secret detector (BUILD.md section 10: "a pre-commit style check fails
// if a likely secret pattern is staged"). Pure functions plus a git-aware
// scanner used by scripts/check.mjs. It never prints a matched value, only the
// file, line and rule, so the report itself cannot leak a secret.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const RULES = [
  { name: 'Stripe secret/restricted key', re: /\b[sr]k_(live|test)_[0-9A-Za-z]{10,}/ },
  { name: 'Stripe webhook secret', re: /\bwhsec_[0-9A-Za-z]{16,}/ },
  { name: 'private key block', re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Twilio API key / auth token style', re: /\bSK[0-9a-f]{32}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[0-9A-Za-z]{30,}/ },
  { name: 'password inside a connection URL', re: /\b(?:postgres(?:ql)?|mysql|mongodb|redis|amqp):\/\/[^:\s/@]+:([^@\s/]{4,})@/ },
];

// Placeholders that are obviously not real: documented examples in .env.example, tests and docs.
const PLACEHOLDER = /(^(pass|pw|pwd)$|change[-_ ]?me|your[-_ ]|example|placeholder|password|passwd|secret|xxxx|\*{3,}|\$\{|<.+>)/i;

export function scanText(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const rule of RULES) {
      const m = rule.re.exec(line);
      if (!m) continue;
      if (rule.name.startsWith('password inside') && PLACEHOLDER.test(m[1])) continue;
      if (/(?:sk|rk)_(?:live|test)_(?:x{6,}|\.{3}|<)/i.test(line)) continue; // obvious documentation placeholder
      hits.push({ line: i + 1, rule: rule.name });
    }
  });
  return hits;
}

const SKIP = /(\.(png|jpg|jpeg|gif|webp|woff2?|ico|pdf|tgz|gz|zip)$|^package-lock\.json$)/i;

// Scans every tracked file plus anything staged. Files that are not valid UTF-8 text are skipped.
export function scanRepo(root) {
  const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString('utf8').split('\0').filter(Boolean);
  const findings = [];
  for (const file of new Set(tracked)) {
    if (SKIP.test(file) || file === '.env' || file.endsWith('.env')) continue;
    let text;
    try { text = readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    for (const hit of scanText(text)) findings.push({ file, ...hit });
  }
  return findings;
}
