// Dev/test-only: lets the booking flow's "Pay" step complete against the fake
// payments adapter by delivering the same payment_intent.succeeded event a
// real Stripe webhook would. Registered ONLY when the adapter is the fake one
// and NODE_ENV is not production (the fake adapter already refuses to boot in
// production, so this is belt and braces). Customer-authenticated and
// ownership-checked like every other booking route.
import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { handleWebhookEvent } from '../../modules/payments/index.js';

export function registerDevRoutes(router, { pool, ctx, adapter, nodeEnv }) {
  if (adapter.kind !== 'fake' || nodeEnv === 'production') return;
  router.post('/api/v1/dev/simulate-payment', { auth: 'customer', schema: { body: z.object({ booking_id: z.string().uuid() }).strict() } }, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT b.id, p.provider_ref, p.amount_cents FROM bookings b
         JOIN customers c ON c.id = b.customer_id
         JOIN payments p ON p.booking_id = b.id AND p.kind = 'initial'
        WHERE b.id = $1 AND c.auth_uid = $2 ORDER BY p.created_at DESC LIMIT 1`,
      [req.body.bookingId, req.actor.uid]
    );
    if (!rows[0]) throw notFound('no payment intent for that booking');
    const raw = JSON.stringify(adapter.buildEvent('payment_intent.succeeded', { id: rows[0].provider_ref, amount: rows[0].amount_cents, metadata: { booking_id: rows[0].id } }));
    await handleWebhookEvent(pool, ctx, adapter, raw, 'fake-sig');
    res.json({ ok: true });
  });
}
