// Regression test for BUILD.md section 9 / hard rule 6: the dev auth
// adapter is a login bypass for local/test use only. The whole server must
// refuse to boot — not just reject at the adapter layer — when
// NODE_ENV=production and AUTH_ADAPTER=dev.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../core/server.js';

test('dev-auth-refuses-production-boot', async () => {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    AUTH_ADAPTER: 'dev',
    VENUE_SLUG: 'wonderworld',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL,
  };

  await assert.rejects(() => createServer(env), /AUTH_ADAPTER=dev is not allowed when NODE_ENV=production/);
});

test('createDevAuthAdapter itself also refuses when called directly under NODE_ENV=production', async () => {
  const { createDevAuthAdapter } = await import('../../core/modules/customers/auth/dev-adapter.js');
  assert.throws(() => createDevAuthAdapter({ nodeEnv: 'production' }), /must never be used when NODE_ENV=production/);
});
