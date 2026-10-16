// POST /webhooks/stripe (BUILD.md 8.3/10): raw body, signature verified,
// replay-tolerance enforced by the adapter's constructWebhookEvent (Stripe's
// own libraries default to a 5-minute tolerance). Auth tier 'signed-webhook'
// skips bearer-token auth entirely (core/api/middleware/auth.js already
// special-cases it) — this route authenticates via the Stripe-Signature
// header instead.
//
// The raw Buffer body this needs is wired up in server.js: express.raw() is
// mounted on this exact path BEFORE the global express.json(), so req.body
// here is never touched by anything that would invalidate the signature.

import { handleWebhookEvent } from '../../modules/payments/index.js';
import { badRequest } from '../../lib/errors.js';

export function registerStripeWebhookRoute(router, { pool, ctx, adapter }) {
  router.post('/webhooks/stripe', { auth: 'signed-webhook', rateLimitTier: 'admin', rateLimitIdentify: () => 'webhooks:stripe' }, async (req, res) => {
    const signatureHeader = req.headers['stripe-signature'];
    if (!signatureHeader) throw badRequest('missing Stripe-Signature header');

    let result;
    try {
      result = await handleWebhookEvent(pool, ctx, adapter, req.body, signatureHeader);
    } catch (err) {
      // An unsigned/forged request: reject with 400 and never log the body
      // (BUILD.md 10: "Reject unsigned requests with 400 and log without
      // the body"). Any other failure (a handler bug, a DB error) is a
      // genuine processing failure — respond 500 so Stripe retries.
      // stripe-node sets `type` (its `name` is just "Error"), so check both.
      if (err.type === 'StripeSignatureVerificationError' || err.name === 'StripeSignatureVerificationError') {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'invalid webhook signature', request_id: req.requestId } });
        return;
      }
      throw err;
    }
    res.status(200).json({ received: true, deduped: result.deduped });
  });
}
