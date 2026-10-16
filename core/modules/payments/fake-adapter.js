// Fake payment adapter: local dev and tests only (BUILD.md section 0 — "Use
// test mode keys only, or the built-in fake"). Same interface as the real
// Stripe adapter (stripe-adapter.js), fully in-memory, and records every
// call so tests can assert on exactly what the payments module asked for.
//
// Webhook events are constructed directly from whatever the test asks for —
// there's no real signature to verify, since there's no real Stripe sending
// anything. `simulateEvent()` is the test-only shortcut; `constructWebhookEvent`
// still exists so the module under test can call the same method name
// regardless of which adapter is wired in.

import { randomUUID } from 'node:crypto';
import { AppError, ErrorCodes } from '../../lib/errors.js';

export function createFakePaymentAdapter() {
  const intents = new Map();
  const refunds = new Map();
  const calls = [];

  function record(method, args) {
    calls.push({ method, args });
  }

  async function createIntent({ amountCents, currency, bookingId, description, metadata, paymentMethodTypes }, idempotencyKey) {
    record('createIntent', { amountCents, currency, bookingId, description, metadata, paymentMethodTypes, idempotencyKey });
    const id = `pi_fake_${randomUUID()}`;
    const intent = {
      id,
      status: 'requires_payment_method',
      amount: amountCents,
      currency: currency.toLowerCase(),
      description,
      metadata: { ...metadata },
      client_secret: `${id}_secret_fake`,
      payment_method_types: paymentMethodTypes ?? ['card'],
    };
    intents.set(id, intent);
    return { ...intent };
  }

  async function updateIntent(intentId, { description, metadata, amountCents } = {}, idempotencyKey) {
    record('updateIntent', { intentId, description, metadata, amountCents, idempotencyKey });
    const intent = intents.get(intentId);
    if (!intent) throw new AppError(ErrorCodes.NOT_FOUND, `fake adapter: no such intent "${intentId}"`, { status: 404 });
    if (description !== undefined) intent.description = description;
    if (metadata !== undefined) intent.metadata = { ...intent.metadata, ...metadata };
    if (amountCents !== undefined) intent.amount = amountCents;
    return { ...intent };
  }

  async function cancelIntent(intentId, idempotencyKey) {
    record('cancelIntent', { intentId, idempotencyKey });
    const intent = intents.get(intentId);
    if (!intent) throw new AppError(ErrorCodes.NOT_FOUND, `fake adapter: no such intent "${intentId}"`, { status: 404 });
    intent.status = 'canceled';
    return { ...intent };
  }

  async function retrieveIntent(intentId) {
    record('retrieveIntent', { intentId });
    const intent = intents.get(intentId);
    if (!intent) throw new AppError(ErrorCodes.NOT_FOUND, `fake adapter: no such intent "${intentId}"`, { status: 404 });
    return { ...intent };
  }

  async function createRefund({ paymentIntentId, amountCents, reason }, idempotencyKey) {
    record('createRefund', { paymentIntentId, amountCents, reason, idempotencyKey });
    const intent = intents.get(paymentIntentId);
    if (!intent) throw new AppError(ErrorCodes.NOT_FOUND, `fake adapter: no such intent "${paymentIntentId}"`, { status: 404 });
    const id = `re_fake_${randomUUID()}`;
    const refund = { id, payment_intent: paymentIntentId, amount: amountCents, reason: reason ?? null, status: 'succeeded' };
    refunds.set(id, refund);
    return { ...refund };
  }

  // Test-only: directly flips a stored intent's status, useful for tests
  // that want retrieveIntent() to reflect a particular state without going
  // through a simulated webhook.
  function setIntentStatus(intentId, status) {
    const intent = intents.get(intentId);
    if (intent) intent.status = status;
  }

  // Test-only: builds a webhook event object shaped like a real Stripe
  // Event, for handleWebhookEvent() to process exactly as it would a real one.
  function buildEvent(type, dataObject) {
    return { id: `evt_fake_${randomUUID()}`, type, data: { object: dataObject } };
  }

  async function constructWebhookEvent(rawBody) {
    // The fake never receives a real signed body — callers use buildEvent()
    // directly instead. This exists only so code paths that always call
    // adapter.constructWebhookEvent(...) don't need an adapter-kind branch.
    return JSON.parse(typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8'));
  }

  return {
    kind: 'fake',
    createIntent,
    updateIntent,
    cancelIntent,
    retrieveIntent,
    createRefund,
    constructWebhookEvent,
    setIntentStatus,
    buildEvent,
    calls,
  };
}
