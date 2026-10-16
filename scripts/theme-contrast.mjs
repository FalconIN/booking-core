#!/usr/bin/env node
// WCAG contrast for every venue theme's text/background token pairs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { venueThemes, checkTheme } from './lib/theme-checks.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;
for (const t of venueThemes(root)) {
  const problems = checkTheme(t.css);
  console.log(`${t.slug}: ${problems.length ? 'FAIL' : 'ok'}`);
  for (const p of problems) { console.error(`  ${p}`); failed = true; }
}
process.exit(failed ? 1 : 0);
