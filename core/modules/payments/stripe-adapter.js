// Real Stripe adapter — the only file that imports the `stripe` package.
// Same interface as fake-adapter.js, so the rest of the payments module
// never branches on which one it's talking to.
//
// API shapes verified against current Stripe docs (source-driven-development,
// BUILD.md section 0), not memory: PaymentIntents + Payment Element (not
// Checkout Sessions), idempotency keys passed as a request option (not a
// body field), stripe.webhooks.constructEvent(payload, signature, secret)
// for signature verification (default 5-minute replay tolerance), and the
// exact webhook event names this module handles — payment_intent.succeeded,
// .payment_failed, .processing, .canceled, charge.refunded,
// charge.dispute.created (docs.stripe.com/api/events/types, checked 2026-10).

import Stripe from 'stripe';

export function createStripePaymentAdapter({ secretKey, webhookSecret }) {
  if (!secretKey) throw new TypeError('createStripePaymentAdapter requires secretKey');
  const stripe = new Stripe(secretKey);

  async function createIntent({ amountCents, currency, bookingId, description, metadata, paymentMethodTypes }, idempotencyKey) {
    const intent = await stripe.paymentIntents.create(
      {
        amount: amountCents,
        currency: currency.toLowerCase(),
        description,
        metadata,
        payment_method_types: paymentMethodTypes,
      },
      { idempotencyKey }
    );
    return intent;
  }

  async function updateIntent(intentId, { description, metadata, amountCents } = {}, idempotencyKey) {
    const params = {};
    if (description !== undefined) params.description = description;
    if (metadata !== undefined) params.metadata = metadata;
    if (amountCents !== undefined) params.amount = amountCents;
    return stripe.paymentIntents.update(intentId, params, { idempotencyKey });
  }

  async function cancelIntent(intentId, idempotencyKey) {
    return stripe.paymentIntents.cancel(intentId, {}, { idempotencyKey });
  }

  async function retrieveIntent(intentId) {
    return stripe.paymentIntents.retrieve(intentId);
  }

  async function createRefund({ paymentIntentId, amountCents, reason }, idempotencyKey) {
    return stripe.refunds.create(
      { payment_intent: paymentIntentId, amount: amountCents, reason },
      { idempotencyKey }
    );
  }

  // `rawBody` must be the unparsed request body (Buffer/string) — see
  // core/api/webhooks/stripe.js, which mounts express.raw() ahead of the
  // global express.json() specifically for this route so the body is never
  // touched before signature verification (Stripe's #1 documented footgun).
  async function constructWebhookEvent(rawBody, signatureHeader) {
    return stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret);
  }

  return {
    kind: 'stripe',
    createIntent,
    updateIntent,
    cancelIntent,
    retrieveIntent,
    createRefund,
    constructWebhookEvent,
  };
}
