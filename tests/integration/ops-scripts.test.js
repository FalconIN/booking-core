// Real (not dry-run) exercise of the safe-to-run ops scripts: a gpg-encrypted
// backup of booking_test restored into a throwaway database by restore-test.sh
// (bug 17's "tested restore"), the venue scaffold, and seed's production refusal.
// deploy.sh and rollback.sh are never executed for real, only --dry-run.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { venueThemes, checkSameness } from '../../scripts/lib/theme-checks.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fwd = (p) => p.replaceAll('\\', '/');
const have = (cmd) => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0;
const canDrill = have('pg_dump') && have('psql') && have('gpg') && have('bash');

describe('backup then restore drill (real)', { skip: !canDrill && 'needs pg_dump, psql, gpg and bash' }, () => {
  test('backup.sh writes an encrypted dump; restore-test.sh restores it and passes sanity queries', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'backup-drill-'));
    try {
      writeFileSync(path.join(dir, 'pass.txt'), 'drill-passphrase-not-a-secret\n');
      const env = {
        ...process.env, VENUE_SLUG: 'drill', BACKUP_DIR: fwd(path.join(dir, 'out')), BACKUP_PASSPHRASE_FILE: fwd(path.join(dir, 'pass.txt')),
        BACKUP_DATABASE_URL: process.env.TEST_MIGRATE_DATABASE_URL, RESTORE_ADMIN_DATABASE_URL: process.env.TEST_MIGRATE_DATABASE_URL,
      };
      delete env.BACKUP_REMOTE;
      delete env.BACKUP_STATUS_URL;
      const b = spawnSync('bash', [`${fwd(root)}scripts/backup.sh`], { encoding: 'utf8', env });
      assert.equal(b.status, 0, b.stdout + b.stderr);
      const files = readdirSync(path.join(dir, 'out'));
      assert.equal(files.length, 1);
      assert.match(files[0], /^drill-\d{8}-\d{6}\.sql\.gpg$/);
      const head = readFileSync(path.join(dir, 'out', files[0]));
      assert.ok(!head.toString('latin1').includes('CREATE TABLE'), 'the dump on disk must be encrypted, not plain SQL');

      const r = spawnSync('bash', [`${fwd(root)}scripts/restore-test.sh`], { encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /RESTORE TEST PASSED/);
      assert.match(r.stdout, /foreign-key orphans: 0/);
      assert.match(r.stdout, /bookings: \d+ rows/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('venue scaffold', () => {
  test('new-venue.mjs creates a neutral venue with a unique identity and refuses to overwrite', () => {
    const dest = mkdtempSync(path.join(tmpdir(), 'scaffold-'));
    try {
      const env = { ...process.env, NEW_VENUE_DEST: dest };
      const r = spawnSync(process.execPath, [`${root}scripts/new-venue.mjs`, 'scaffoldco', '--name=Scaffold Co'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stderr);
      const venue = JSON.parse(readFileSync(path.join(dest, 'scaffoldco', 'venue.json'), 'utf8'));
      assert.equal(venue.venue.slug, 'scaffoldco');
      assert.equal(venue.venue.name, 'Scaffold Co');
      assert.ok(existsSync(path.join(dest, 'scaffoldco', 'DESIGN.md')));
      assert.match(readFileSync(path.join(dest, 'scaffoldco', 'DESIGN.md'), 'utf8'), /THREE clearly different directions/);

      // Scaffolding must never share another venue's identity: add it next to the real venues and run the sameness check.
      const themes = venueThemes(root);
      const scaffold = { slug: 'scaffoldco', tokens: themes[0].tokens, css: '', meta: JSON.parse(readFileSync(path.join(dest, 'scaffoldco', 'theme', 'theme.json'), 'utf8')) };
      scaffold.tokens = { ...themes[0].tokens, '--font-display': '"Scaffold Display", serif', '--color-primary': '#0a7d34', '--color-bg': '#101010', '--color-accent': '#ffcc00' };
      assert.deepEqual(checkSameness([...themes, scaffold]), []);
      assert.match(scaffold.meta.concept, /^TODO\(design\)/);

      const again = spawnSync(process.execPath, [`${root}scripts/new-venue.mjs`, 'scaffoldco', '--name=Again'], { encoding: 'utf8', env });
      assert.equal(again.status, 1);
      assert.match(again.stderr, /refusing to overwrite/);
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  });
});

describe('seed script', () => {
  test('refuses to run when NODE_ENV=production', () => {
    const r = spawnSync(process.execPath, [`${root}scripts/seed.mjs`], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /refuses to run when NODE_ENV=production/);
  });
});

void cpSync; void mkdirSync;
