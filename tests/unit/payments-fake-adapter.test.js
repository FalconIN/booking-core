import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createFakePaymentAdapter } from '../../core/modules/payments/fake-adapter.js';

describe('fake payment adapter', () => {
  test('createIntent returns a usable intent and records the call', async () => {
    const adapter = createFakePaymentAdapter();
    const intent = await adapter.createIntent(
      { amountCents: 5000, currency: 'NZD', bookingId: 'b1', description: 'desc', metadata: { booking_ref: 'AB12CD' }, paymentMethodTypes: ['card'] },
      'idem-1'
    );
    assert.equal(intent.amount, 5000);
    assert.equal(intent.status, 'requires_payment_method');
    assert.ok(intent.client_secret);
    assert.equal(adapter.calls.at(-1).method, 'createIntent');
    assert.equal(adapter.calls.at(-1).args.idempotencyKey, 'idem-1');
  });

  test('updateIntent mutates description/metadata/amount in place', async () => {
    const adapter = createFakePaymentAdapter();
    const intent = await adapter.createIntent({ amountCents: 1000, currency: 'NZD', bookingId: 'b1', description: 'old', metadata: {}, paymentMethodTypes: ['card'] }, 'k1');
    const updated = await adapter.updateIntent(intent.id, { description: 'new', amountCents: 2000 }, 'k2');
    assert.equal(updated.description, 'new');
    assert.equal(updated.amount, 2000);
  });

  test('cancelIntent sets status to canceled', async () => {
    const adapter = createFakePaymentAdapter();
    const intent = await adapter.createIntent({ amountCents: 1000, currency: 'NZD', bookingId: 'b1', description: 'd', metadata: {}, paymentMethodTypes: ['card'] }, 'k1');
    const canceled = await adapter.cancelIntent(intent.id, 'k2');
    assert.equal(canceled.status, 'canceled');
  });

  test('createRefund records a refund against an existing intent', async () => {
    const adapter = createFakePaymentAdapter();
    const intent = await adapter.createIntent({ amountCents: 5000, currency: 'NZD', bookingId: 'b1', description: 'd', metadata: {}, paymentMethodTypes: ['card'] }, 'k1');
    const refund = await adapter.createRefund({ paymentIntentId: intent.id, amountCents: 2000, reason: 'customer_request' }, 'k2');
    assert.equal(refund.status, 'succeeded');
    assert.equal(refund.amount, 2000);
  });

  test('createRefund against an unknown intent throws NOT_FOUND', async () => {
    const adapter = createFakePaymentAdapter();
    await assert.rejects(adapter.createRefund({ paymentIntentId: 'pi_nope', amountCents: 100 }, 'k'), (err) => err.code === 'NOT_FOUND');
  });

  test('buildEvent + constructWebhookEvent round-trips a simulated webhook payload', async () => {
    const adapter = createFakePaymentAdapter();
    const event = adapter.buildEvent('payment_intent.succeeded', { id: 'pi_1', amount: 5000, metadata: { booking_id: 'b1' } });
    const parsed = await adapter.constructWebhookEvent(JSON.stringify(event));
    assert.equal(parsed.type, 'payment_intent.succeeded');
    assert.equal(parsed.data.object.id, 'pi_1');
  });
});
