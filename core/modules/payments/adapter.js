// Single place that picks the payment adapter from validated env — mirrors
// core/modules/customers/auth/index.js's createAuthAdapter. core/lib/config.js
// has already rejected PAYMENTS_ADAPTER=fake + NODE_ENV=production before
// this ever runs, but the guard is repeated here too (same reasoning as the
// dev auth adapter's redundant check): never trust a single gate for "this
// must not run against real money in production."

import { createStripePaymentAdapter } from './stripe-adapter.js';
import { createFakePaymentAdapter } from './fake-adapter.js';

export function createPaymentAdapter(env) {
  if (env.PAYMENTS_ADAPTER === 'stripe') {
    return createStripePaymentAdapter({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET });
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('PAYMENTS_ADAPTER=fake must never be used when NODE_ENV=production');
  }
  return createFakePaymentAdapter();
}
