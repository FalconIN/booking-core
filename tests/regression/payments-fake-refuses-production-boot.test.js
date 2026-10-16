// Mirrors dev-auth-refuses-production-boot.test.js: the fake payment
// adapter never talks to a real bank, so the whole server must refuse to
// boot — not just reject at the adapter layer — when NODE_ENV=production
// and PAYMENTS_ADAPTER=fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../core/server.js';

test('payments-fake-refuses-production-boot', async () => {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    AUTH_ADAPTER: 'firebase',
    FIREBASE_PROJECT_ID: 'proj',
    FIREBASE_CLIENT_EMAIL: 'a@b.com',
    FIREBASE_PRIVATE_KEY: 'key',
    PAYMENTS_ADAPTER: 'fake',
    VENUE_SLUG: 'wonderworld',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL,
  };

  await assert.rejects(() => createServer(env), /PAYMENTS_ADAPTER=fake is not allowed when NODE_ENV=production/);
});

test('createPaymentAdapter itself also refuses when called directly under NODE_ENV=production', async () => {
  const { createPaymentAdapter } = await import('../../core/modules/payments/adapter.js');
  assert.throws(
    () => createPaymentAdapter({ NODE_ENV: 'production', PAYMENTS_ADAPTER: 'fake' }),
    /PAYMENTS_ADAPTER=fake must never be used when NODE_ENV=production/
  );
});
