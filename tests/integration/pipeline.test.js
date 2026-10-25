// Exercises the real "one API front door" pipeline end to end against a
// live ephemeral server and a real Postgres (rate_limits table), rather than
// mocking any stage. Uses TEST_DATABASE_URL (booking_test), never DATABASE_URL.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { createPool } from '../../core/lib/db.js';
import { createRouterFactory } from '../../core/api/router.js';
import { requestIdMiddleware } from '../../core/api/middleware/request-id.js';
import { errorHandlerMiddleware, notFoundMiddleware } from '../../core/api/middleware/error-handler.js';
import { buildRateLimitTiers } from '../../core/api/middleware/rate-limit.js';
import { createDevAuthAdapter, encodeDevToken } from '../../core/modules/customers/auth/dev-adapter.js';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

let pool;
let server;
let baseUrl;

before(async () => {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL must be set to run integration tests');
  pool = createPool({ connectionString: TEST_DATABASE_URL });
  // Isolate this file's rate-limit buckets from any other test file running
  // concurrently against the same database. Buckets are "<tier>:<identifier>",
  // so match on the identifier prefix anywhere in the bucket, not just the start.
  await pool.query("DELETE FROM rate_limits WHERE bucket LIKE '%pipelinetest%'");

  const authAdapter = createDevAuthAdapter({ nodeEnv: 'test' });
  // The auth-failure throttle is keyed on the client IP alone, so every test
  // file that provokes a 401 shares one bucket on 127.0.0.1. This file asserts
  // on 401 and 403 bodies, which a shared throttle would turn into 429s, so it
  // raises the auth tier out of the way the same way tests/helpers/admin-app.js
  // does. Rate limiting itself is still exercised, on its own isolated bucket.
  const rateLimitTiers = buildRateLimitTiers({
    global: { windowSec: 60, limit: 3 },
    auth: { windowSec: 60, limit: 10000 },
  });
  const routerFactory = createRouterFactory({ pool, authAdapter, rateLimitTiers });

  routerFactory.get('/public-echo', { auth: 'public', rateLimitTier: 'admin', rateLimitIdentify: () => 'pipelinetest:public' }, (req, res) => {
    res.json({ ok: true });
  });
  routerFactory.get('/rate-limit-probe', { auth: 'public', rateLimitIdentify: () => 'pipelinetest:ratelimit' }, (req, res) => {
    res.json({ ok: true });
  });
  routerFactory.get('/customer-only', { auth: 'customer', rateLimitTier: 'admin', rateLimitIdentify: () => 'pipelinetest:customer' }, (req, res) => {
    res.json({ uid: req.actor.uid, role: req.actor.role });
  });
  routerFactory.get('/admin-only', { auth: 'admin', rateLimitTier: 'admin', rateLimitIdentify: () => 'pipelinetest:admin' }, (req, res) => {
    res.json({ ok: true });
  });
  routerFactory.post(
    '/validated',
    { auth: 'public', rateLimitTier: 'admin', rateLimitIdentify: () => 'pipelinetest:validated', schema: { body: z.object({ name: z.string().min(1) }).strict() } },
    (req, res) => {
      res.json({ received: req.body.name });
    }
  );

  const app = express();
  app.use(requestIdMiddleware());
  app.use(helmet());
  app.use(express.json({ limit: '1kb' }));
  app.use(routerFactory.expressRouter);
  app.use(notFoundMiddleware());
  app.use(errorHandlerMiddleware());

  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

describe('pipeline: request-id + security headers (global stages)', () => {
  test('every response carries X-Request-Id', async () => {
    const res = await fetch(`${baseUrl}/public-echo`);
    assert.ok(res.headers.get('x-request-id'));
  });

  test('a provided X-Request-Id is propagated back', async () => {
    const res = await fetch(`${baseUrl}/public-echo`, { headers: { 'X-Request-Id': 'my-fixed-id' } });
    assert.equal(res.headers.get('x-request-id'), 'my-fixed-id');
  });

  test('security headers (helmet) are present', async () => {
    const res = await fetch(`${baseUrl}/public-echo`);
    assert.ok(res.headers.get('x-content-type-options'));
    assert.ok(res.headers.get('x-frame-options'));
  });

  test('unknown routes get the standard error envelope', async () => {
    const res = await fetch(`${baseUrl}/does-not-exist`);
    const body = await res.json();
    assert.equal(res.status, 404);
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.ok(body.error.request_id);
  });
});

describe('pipeline: body-size limit', () => {
  test('rejects a body over the configured limit', async () => {
    const bigName = 'x'.repeat(5000);
    const res = await fetch(`${baseUrl}/validated`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: bigName }),
    });
    assert.equal(res.status, 413);
  });
});

describe('pipeline: auth stage', () => {
  test('customer-tier route rejects a request with no token', async () => {
    const res = await fetch(`${baseUrl}/customer-only`);
    const body = await res.json();
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHORIZED');
  });

  test('customer-tier route rejects a malformed token', async () => {
    const res = await fetch(`${baseUrl}/customer-only`, { headers: { Authorization: 'Bearer not-a-real-token' } });
    assert.equal(res.status, 401);
  });

  test('customer-tier route accepts a valid dev token', async () => {
    const token = encodeDevToken({ uid: 'cust-1', role: 'customer' });
    const res = await fetch(`${baseUrl}/customer-only`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.uid, 'cust-1');
  });

  test('admin-tier route rejects a customer-role token (role too low)', async () => {
    const token = encodeDevToken({ uid: 'cust-1', role: 'customer' });
    const res = await fetch(`${baseUrl}/admin-only`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json();
    assert.equal(res.status, 403);
    assert.equal(body.error.code, 'FORBIDDEN');
  });

  test('admin-tier route accepts an admin-role token', async () => {
    const token = encodeDevToken({ uid: 'admin-1', role: 'admin' });
    const res = await fetch(`${baseUrl}/admin-only`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
  });
});

describe('pipeline: validation stage', () => {
  test('rejects an unknown field (schema .strict())', async () => {
    const res = await fetch(`${baseUrl}/validated`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ok', extra: 'nope' }),
    });
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
  });

  test('accepts a valid body', async () => {
    const res = await fetch(`${baseUrl}/validated`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ok' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.received, 'ok');
  });
});

describe('pipeline: Postgres-backed rate limiting', () => {
  test('allows up to the configured limit then returns 429', async () => {
    const results = [];
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${baseUrl}/rate-limit-probe`);
      results.push(res.status);
    }
    assert.ok(results.slice(0, 3).every((s) => s === 200), `expected first 3 to pass, got ${results}`);
    assert.ok(results.slice(3).every((s) => s === 429), `expected remaining to be rate-limited, got ${results}`);
  });
});
