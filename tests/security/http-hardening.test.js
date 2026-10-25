// BUILD.md section 10 against the REAL server pipeline (createServer): headers,
// content-type, body limits, error envelope, CORS allowlist, validation of
// unknown fields, honeypot, unsigned webhooks.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../core/server.js';
import { corsAllowlist } from '../../core/api/middleware/security.js';
import { createBotCheck } from '../../core/lib/bot-check.js';
import { rateLimitOverridesFromEnv, buildRateLimitTiers } from '../../core/api/middleware/rate-limit.js';
import { encodeDevToken } from '../../core/modules/customers/auth/dev-adapter.js';

let app;
let pool;
let server;
let base;
const customer = `Bearer ${encodeDevToken({ uid: `sec-${Date.now()}`, email: 'sec@example.invalid', role: 'customer' })}`;
const json = (extra = {}) => ({ 'Content-Type': 'application/json', ...extra });

before(async () => {
  const env = { ...process.env, VENUE_SLUG: 'wonderworld', DATABASE_URL: process.env.TEST_DATABASE_URL, NODE_ENV: 'test', AUTH_ADAPTER: 'dev', PAYMENTS_ADAPTER: 'fake', NOTIFY_ADAPTER: 'fake', LOG_LEVEL: 'fatal', STRIPE_WEBHOOK_SECRET: 'whsec_unit_test_placeholder_value', TWILIO_AUTH_TOKEN: 'twilio-test-token', RATE_LIMIT_HOLD_LIMIT: '10000', RATE_LIMIT_GLOBAL_LIMIT: '10000', RATE_LIMIT_AUTH_LIMIT: '10000' };
  ({ app, pool } = await createServer(env));
  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

describe('security headers', () => {
  test('CSP, frame-ancestors, nosniff, referrer policy, permissions policy; no X-Powered-By', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(await res.text(), 'ok');
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self' https:\/\/js\.stripe\.com https:\/\/www\.gstatic\.com/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), 'no inline scripts');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('referrer-policy'));
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('x-request-id'));
  });

  test('HSTS is switched on for production in the server wiring', async () => {
    const { readFileSync } = await import('node:fs');
    assert.match(readFileSync(new URL('../../core/server.js', import.meta.url), 'utf8'), /hsts: env\.NODE_ENV === 'production'/);
  });
});

describe('request hygiene and the error envelope', () => {
  test('a body that is not application/json gets 415 before any handler', async () => {
    const res = await fetch(`${base}/api/v1/bookings`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: customer }, body: 'a=b' });
    assert.equal(res.status, 415);
    assert.equal((await res.json()).error.code, 'UNSUPPORTED_MEDIA_TYPE');
  });

  test('malformed JSON is 400 and an oversized body is 413, both in the standard envelope without internals', async () => {
    const bad = await fetch(`${base}/api/v1/bookings`, { method: 'POST', headers: json({ Authorization: customer }), body: '{"a":' });
    assert.equal(bad.status, 400);
    const big = await fetch(`${base}/api/v1/bookings`, { method: 'POST', headers: json({ Authorization: customer }), body: JSON.stringify({ pad: 'x'.repeat(200_000) }) });
    assert.equal(big.status, 413);
    for (const r of [bad, big]) {
      const body = await r.clone().json().catch(async () => ({ error: {} }));
      assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message', 'request_id']);
    }
  });

  test('404 and 401 use the envelope; no stack traces, SQL or file paths leak', async () => {
    for (const [path, status] of [['/api/nope', 404], ['/api/v1/admin/today', 401]]) {
      const res = await fetch(`${base}${path}`);
      const text = await res.text();
      assert.equal(res.status, status);
      assert.ok(JSON.parse(text).error.request_id);
      assert.ok(!/(\bat .*\(|node_modules|SELECT |\.js:\d+)/.test(text), text);
    }
  });

  test('unknown fields are rejected, not ignored', async () => {
    const res = await fetch(`${base}/api/v1/bookings`, { method: 'POST', headers: json({ Authorization: customer }), body: JSON.stringify({ package_key: 'whole_venue_hire', local_date: '2027-01-03', local_start: '17:00', guests: { adults: 2, children: 0 }, customer: { name: 'Sec Test', phone: '021 555 0100' }, idempotency_key: 'k', role: 'admin', priceCents: 1 }) });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'VALIDATION_ERROR');
  });

  test('over-long strings are rejected (length caps)', async () => {
    const res = await fetch(`${base}/api/v1/bookings`, { method: 'POST', headers: json({ Authorization: customer }), body: JSON.stringify({ package_key: 'x'.repeat(500), local_date: '2027-01-03', local_start: '17:00', guests: { adults: 2, children: 0 }, customer: { name: 'Sec Test', phone: '021 555 0100' }, idempotency_key: 'k' }) });
    assert.equal(res.status, 400);
  });
});

describe('abuse controls', () => {
  test('a filled honeypot field is refused with a generic 400', async () => {
    const res = await fetch(`${base}/api/v1/bookings`, { method: 'POST', headers: json({ Authorization: customer }), body: JSON.stringify({ package_key: 'whole_venue_hire', local_date: '2027-01-03', local_start: '17:00', guests: { adults: 2, children: 0 }, customer: { name: 'Sec Test', phone: '021 555 0100' }, idempotency_key: 'hp-1', website: 'http://spam.example' }) });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.message, 'Invalid request');
  });

  test('bot-check hook: off by default; turnstile mode fails closed and accepts only a verified token (injected fetch, no network)', async () => {
    assert.equal(await createBotCheck({ BOT_CHECK: 'off' }).verify({ token: undefined }), true);
    const env = { BOT_CHECK: 'turnstile', TURNSTILE_SECRET_KEY: 'secret-for-test', TURNSTILE_VERIFY_URL: 'https://verify.example.invalid/siteverify' };
    const ok = createBotCheck(env, { fetchFn: async () => ({ json: async () => ({ success: true }) }) });
    const no = createBotCheck(env, { fetchFn: async () => ({ json: async () => ({ success: false }) }) });
    const down = createBotCheck(env, { fetchFn: async () => { throw new Error('network'); } });
    assert.equal(await ok.verify({ token: 't' }), true);
    assert.equal(await ok.verify({ token: '' }), false);
    assert.equal(await no.verify({ token: 't' }), false);
    assert.equal(await down.verify({ token: 't' }), false);
    assert.throws(() => createBotCheck({ BOT_CHECK: 'turnstile' }));
  });

  test('rate-limit tiers take env overrides', () => {
    const o = rateLimitOverridesFromEnv({ RATE_LIMIT_HOLD_LIMIT: 3, RATE_LIMIT_HOLD_WINDOW_SEC: 30 });
    const tiers = buildRateLimitTiers(o);
    assert.deepEqual(tiers.hold, { windowSec: 30, limit: 3 });
    assert.equal(tiers.global.limit, 120);
  });
});

describe('CORS allowlist from venue.domains', () => {
  test('a foreign origin gets no CORS headers and a refused preflight', async () => {
    const res = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const pre = await fetch(`${base}/api/v1/bookings`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(pre.status, 403);
  });

  test('only domains listed in venue.json are allowed; TODO placeholders are ignored', () => {
    const cors = corsAllowlist(['TODO', 'book.example.invalid']);
    assert.deepEqual([...cors.allowed].sort(), ['https://book.example.invalid', 'https://www.book.example.invalid']);
    const headers = {};
    const res = { setHeader: (k, v) => { headers[k] = v; }, status: () => ({ end: () => {} }) };
    cors.middleware()({ headers: { origin: 'https://book.example.invalid' }, method: 'GET' }, res, () => {});
    assert.equal(headers['Access-Control-Allow-Origin'], 'https://book.example.invalid');
  });
});

describe('webhooks reject unsigned requests with 400 and never echo the body', () => {
  test('stripe (real adapter, dummy key, no network) and twilio', async () => {
    const env = { ...process.env, VENUE_SLUG: 'wonderworld', DATABASE_URL: process.env.TEST_DATABASE_URL, NODE_ENV: 'test', AUTH_ADAPTER: 'dev', PAYMENTS_ADAPTER: 'stripe', NOTIFY_ADAPTER: 'fake', LOG_LEVEL: 'fatal', STRIPE_SECRET_KEY: ['sk', 'test', 'dummy0123456789'].join('_'), STRIPE_WEBHOOK_SECRET: ['whsec', 'dummy0123456789'].join('_'), TWILIO_AUTH_TOKEN: 'twilio-test-token' };
    const stripeApp = await createServer(env);
    const srv = await new Promise((resolve) => { const s = stripeApp.app.listen(0, () => resolve(s)); });
    const url = `http://127.0.0.1:${srv.address().port}`;
    try {
      const marker = 'secret-marker-body-12345';
      const bad = await fetch(`${url}/webhooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=bad' }, body: JSON.stringify({ marker }) });
      assert.equal(bad.status, 400);
      assert.ok(!(await bad.text()).includes(marker));
      const none = await fetch(`${url}/webhooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(none.status, 400);
      const twilio = await fetch(`${url}/webhooks/twilio-status`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'bad' }, body: `MessageSid=SM1&MessageStatus=delivered&x=${marker}` });
      assert.equal(twilio.status, 400);
      assert.ok(!(await twilio.text()).includes(marker));
    } finally {
      await new Promise((resolve) => srv.close(resolve));
      await stripeApp.pool.end();
    }
  });
});
