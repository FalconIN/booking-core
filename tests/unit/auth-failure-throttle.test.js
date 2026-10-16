import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authMiddleware } from '../../core/api/middleware/auth.js';

const run = (mw, headers = {}) => new Promise((resolve) => mw({ headers, ip: '203.0.113.7' }, {}, (err) => resolve(err ?? null)));

test('failed and missing credentials count against the auth tier and become 429 once over the limit', async () => {
  let failures = 0;
  const limit = 3;
  const onFailure = async () => { failures += 1; return failures > limit; };
  const adapter = { verifyToken: async () => { throw new Error('bad token'); } };
  const mw = authMiddleware(adapter, 'customer', { onFailure });

  const codes = [];
  for (let i = 0; i < 5; i += 1) codes.push((await run(mw, i % 2 ? { authorization: 'Bearer nope' } : {})).code);
  assert.deepEqual(codes, ['UNAUTHORIZED', 'UNAUTHORIZED', 'UNAUTHORIZED', 'RATE_LIMITED', 'RATE_LIMITED']);
});

test('a valid token never touches the failure counter', async () => {
  let touched = 0;
  const adapter = { verifyToken: async () => ({ uid: 'u', email: null, role: 'customer' }) };
  const mw = authMiddleware(adapter, 'customer', { onFailure: async () => { touched += 1; return true; } });
  assert.equal(await run(mw, { authorization: 'Bearer ok' }), null);
  assert.equal(touched, 0);
});
