// POST /webhooks/twilio-status: signature-validated (BUILD.md 8.5/10),
// records delivery state on the matching outbox row.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Twilio from 'twilio';
import { createPool } from '../../core/lib/db.js';
import { createRouterFactory } from '../../core/api/router.js';
import { requestIdMiddleware } from '../../core/api/middleware/request-id.js';
import { errorHandlerMiddleware, notFoundMiddleware } from '../../core/api/middleware/error-handler.js';
import { buildRateLimitTiers } from '../../core/api/middleware/rate-limit.js';
import { createDevAuthAdapter } from '../../core/modules/customers/auth/dev-adapter.js';
import { registerTwilioStatusRoute } from '../../core/api/webhooks/twilio.js';
import { enqueue } from '../../core/modules/notify/index.js';

const AUTH_TOKEN = 'test_auth_token_for_twilio_signature';
let pool;
let server;
let baseUrl;

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  const authAdapter = createDevAuthAdapter({ nodeEnv: 'test' });
  const rateLimitTiers = buildRateLimitTiers({ admin: { windowSec: 60, limit: 10000 } });
  const routerFactory = createRouterFactory({ pool, authAdapter, rateLimitTiers });
  registerTwilioStatusRoute(routerFactory, { pool, authToken: AUTH_TOKEN });

  const app = express();
  app.use(requestIdMiddleware());
  app.use(express.urlencoded({ extended: false }));
  app.use(routerFactory.expressRouter);
  app.use(notFoundMiddleware());
  app.use(errorHandlerMiddleware());

  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function postStatusCallback(params) {
  const url = `${baseUrl}/webhooks/twilio-status`;
  const signature = Twilio.getExpectedTwilioSignature(AUTH_TOKEN, url, params);
  const body = new URLSearchParams(params).toString();
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': signature },
    body,
  });
}

describe('twilio-status-webhook', () => {
  test('rejects a request with a forged/missing signature', async () => {
    const res = await fetch(`${baseUrl}/webhooks/twilio-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'not-a-real-signature' },
      body: 'MessageSid=SM123&MessageStatus=delivered',
    });
    assert.equal(res.status, 400);
  });

  test('a correctly-signed "failed" status marks the matching outbox row failed with the error recorded', async () => {
    const dedupeKey = `test:twilio-status:${Date.now()}`;
    await enqueue(pool, { dedupeKey, channel: 'sms', template: 'booking_confirmed', payload: { to: '+64210000000', body: 'x' } });
    await pool.query(`UPDATE notifications_outbox SET status = 'sent', provider_ref = $1 WHERE dedupe_key = $2`, ['SMtest123', dedupeKey]);

    const res = await postStatusCallback({ MessageSid: 'SMtest123', MessageStatus: 'failed', ErrorCode: '30003', ErrorMessage: 'Unreachable destination handset' });
    assert.equal(res.status, 200);

    const { rows } = await pool.query('SELECT status, last_error FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
    assert.equal(rows[0].status, 'failed');
    assert.equal(rows[0].last_error, 'Unreachable destination handset');
  });

  test('a correctly-signed "delivered" status leaves an already-sent row untouched', async () => {
    const dedupeKey = `test:twilio-status-delivered:${Date.now()}`;
    await enqueue(pool, { dedupeKey, channel: 'sms', template: 'booking_confirmed', payload: { to: '+64210000000', body: 'x' } });
    await pool.query(`UPDATE notifications_outbox SET status = 'sent', provider_ref = $1 WHERE dedupe_key = $2`, ['SMtest456', dedupeKey]);

    const res = await postStatusCallback({ MessageSid: 'SMtest456', MessageStatus: 'delivered' });
    assert.equal(res.status, 200);

    const { rows } = await pool.query('SELECT status FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
    assert.equal(rows[0].status, 'sent');
  });
});
