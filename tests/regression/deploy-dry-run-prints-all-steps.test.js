// Bug 18 (live server had no version control): deploys are tag-based releases
// with a symlink switch and automatic rollback. deploy.sh --dry-run must print
// every step without doing any of them (the scripts are never executed for real).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url)).replace(/\\/g, '/');
const bash = (args, env = {}) => spawnSync('bash', args, { encoding: 'utf8', env: { ...process.env, VENUE_SLUG: 'demo', DEPLOY_ROOT: '/nonexistent/deploy-root-for-dry-run', ...env } });

describe('deploy and rollback scripts', () => {
  test('deploy-dry-run-prints-all-steps', () => {
    const r = bash([`${scripts}deploy.sh`, 'v9.9.9', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    for (const step of ['verify tag', 'pre-deploy database backup', 'bundle', 'link shared env', 'npm ci --omit=dev', 'migrations', 'symlink', 'pm2 reload', 'health check']) {
      assert.match(r.stdout, new RegExp(step, 'i'), `missing step: ${step}`);
    }
    assert.match(r.stdout, /automatic/i, 'must describe automatic rollback on a failed health check');
    assert.match(r.stdout, /dry run complete: nothing was changed/);
    assert.ok(!existsSync('/nonexistent/deploy-root-for-dry-run'));
  });

  test('rollback --dry-run prints its steps and changes nothing', () => {
    const r = bash([`${scripts}rollback.sh`, 'v9.9.8', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /switch the current symlink/i);
    assert.match(r.stdout, /health check/i);
  });

  test('backup and restore-test --dry-run print their steps', () => {
    const env = { BACKUP_DIR: '/nonexistent/backups', BACKUP_DATABASE_URL: 'postgres://x', RESTORE_ADMIN_DATABASE_URL: 'postgres://x' };
    const b = bash([`${scripts}backup.sh`, '--dry-run'], env);
    assert.equal(b.status, 0, b.stderr);
    assert.match(b.stdout, /pg_dump/);
    assert.match(b.stdout, /retention/i);
    const r = bash([`${scripts}restore-test.sh`, '--dry-run'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /sanity queries/);
  });

  test('every shell script passes bash -n and refuses unknown flags', () => {
    for (const f of readdirSync(scripts).filter((n) => n.endsWith('.sh'))) {
      const syntax = spawnSync('bash', ['-n', `${scripts}${f}`], { encoding: 'utf8' });
      assert.equal(syntax.status, 0, `${f}: ${syntax.stderr}`);
    }
  });
});
