// A route that omits a declared auth tier must not be registerable at all —
// this is enforced synchronously at registration time, not as a style rule.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRouterFactory, VALID_AUTH_TIERS } from '../../core/api/router.js';

function fakeDeps() {
  return { pool: {}, authAdapter: { verifyToken: async () => ({ uid: 'x', role: 'customer' }) }, rateLimitTiers: { global: { windowSec: 60, limit: 10 } } };
}

describe('router factory enforces the auth-tier pipeline contract', () => {
  test('throws when options object is missing entirely', () => {
    const router = createRouterFactory(fakeDeps());
    assert.throws(() => router.get('/x', undefined, () => {}), /missing its options object/);
  });

  test('throws when auth tier is missing', () => {
    const router = createRouterFactory(fakeDeps());
    assert.throws(() => router.get('/x', {}, () => {}), /must declare a valid auth tier/);
  });

  test('throws when auth tier is not one of the valid tiers', () => {
    const router = createRouterFactory(fakeDeps());
    assert.throws(() => router.post('/x', { auth: 'superadmin' }, () => {}), /must declare a valid auth tier/);
  });

  test('succeeds for every valid tier', () => {
    const router = createRouterFactory(fakeDeps());
    for (const tier of VALID_AUTH_TIERS) {
      assert.doesNotThrow(() => router.get(`/ok-${tier}`, { auth: tier }, () => {}));
    }
  });
});
