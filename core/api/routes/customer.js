// Customer API, v1 (see docs/API.md). Every route here is `auth: 'customer'`
// and reads req.actor.uid (verified claims), never a client-supplied id, to
// resolve "my own bookings". Ownership for a specific :id is enforced both here
// (getOwnBookingOr404) and inside the booking module (defense in depth).
//
// A "hold" is a booking in state `held`: POST /bookings creates one, the
// response carries the single `expires_at` + `server_now` pair every screen's
// countdown uses (bug 7).

import { z } from 'zod';
import { notFound, badRequest, forbidden } from '../../lib/errors.js';
import { createOrReuseIntent, createAdjustmentIntent, createRefund } from '../../modules/payments/index.js';
import { requestHold, quoteEdit, editBooking, quoteCancel, cancelBooking } from '../../modules/booking/index.js';
import { abandonHold } from '../../modules/booking/holds.js';
import { findCustomerByAuthUid } from '../../modules/customers/index.js';
import { bookingDto } from '../dto.js';

const IdParam = z.object({ id: z.string().uuid() }).strict();
const GuestsSchema = z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict();
const AddonSelectionSchema = z
  .object({
    addon_key: z.string().min(1).max(64),
    selection_quantity: z.number().int().positive().optional(),
    variants: z.array(z.object({ variant_key: z.string().min(1).max(64), quantity: z.number().int().positive() }).strict()).min(1).max(50),
  })
  .strict();
// `ticket_tiers` packages are priced by named tickets and derive their guest
// split from them, so `guests` is optional here and price() enforces which of
// the two a given package actually requires.
const TicketSchema = z.object({ tier_key: z.string().min(1).max(64), quantity: z.number().int().positive().max(1000) }).strict();
const BundleSchema = z
  .object({ bundle_key: z.string().min(1).max(64), composition_index: z.number().int().nonnegative().max(9).optional(), quantity: z.number().int().positive().max(1000) })
  .strict();
const CustomerDetailsSchema = z
  .object({ name: z.string().trim().min(1).max(200), phone: z.string().trim().min(1).max(30), email: z.string().email().max(254).optional() })
  .strict();

export const CreateBookingSchema = z
  .object({
    package_key: z.string().min(1).max(64),
    local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    local_start: z.string().regex(/^\d{2}:\d{2}$/),
    guests: GuestsSchema.optional(),
    tickets: z.array(TicketSchema).max(20).optional(),
    bundles: z.array(BundleSchema).max(20).optional(),
    addons: z.array(AddonSelectionSchema).max(50).optional(),
    notes: z.string().max(2000).optional(),
    dietary_notes: z.string().max(2000).optional(),
    customer: CustomerDetailsSchema,
    idempotency_key: z.string().min(1).max(128),
    // Abuse controls: `website` is a honeypot (hidden in the form; a human leaves it empty), `bot_token` feeds the optional bot-check hook.
    website: z.string().max(200).optional(),
    bot_token: z.string().max(2048).optional(),
  })
  .strict();

export const EditChangesSchema = CreateBookingSchema.omit({ idempotency_key: true, website: true, bot_token: true, customer: true }).partial().strict();

async function getOwnBookingOr404(pool, bookingId, actor) {
  const { rows } = await pool.query(
    `SELECT b.* FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.id = $1 AND c.auth_uid = $2`,
    [bookingId, actor.uid]
  );
  if (!rows[0]) throw notFound('booking not found');
  return rows[0];
}

async function itemsFor(pool, bookingId) {
  return (await pool.query('SELECT * FROM booking_items WHERE booking_id = $1 ORDER BY addon_key, variant_key', [bookingId])).rows;
}

export function registerCustomerBookingRoutes(router, { pool, ctx, adapter, botCheck = { enabled: false, verify: async () => true }, rateLimitTiers = null }) {
  const serverNow = () => ctx.time.now().toUTC().toISO();

  // The signed-in customer's own profile (to prefill the details step).
  router.get('/api/v1/me', { auth: 'customer' }, async (req, res) => {
    const c = await findCustomerByAuthUid(pool, req.actor.uid);
    res.json({ uid: req.actor.uid, role: req.actor.role, name: c?.name ?? null, email: c?.email ?? req.actor.email ?? null, phone: c?.phone_e164 ?? null });
  });

  // Create (or resume) a hold. Idempotent on idempotency_key.
  router.post('/api/v1/bookings', { auth: 'customer', rateLimitTier: 'hold', schema: { body: CreateBookingSchema } }, async (req, res) => {
    const { website, botToken, ...input } = req.body;
    if (website) throw badRequest('Invalid request'); // honeypot filled: a bot
    if (!(await botCheck.verify({ token: botToken, ip: req.ip }))) throw forbidden('Bot check failed');
    // Pass the configured hold tier through: requestHold's own per-customer/IP
    // limiter would otherwise silently fall back to the built-in defaults and
    // ignore the env overrides this deployment was started with.
    const result = await requestHold(pool, ctx, { ...input, source: 'web' }, req.actor, { ip: req.ip, rateLimitTiers: rateLimitTiers?.hold });
    res.status(result.resumed ? 200 : 201).json({
      booking: bookingDto(result.booking, { items: await itemsFor(pool, result.booking.id) }),
      expires_at: result.expires_at,
      server_now: result.server_now,
      resumed: result.resumed === true,
    });
  });

  router.get('/api/v1/bookings', { auth: 'customer' }, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT b.* FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.auth_uid = $1 ORDER BY b.created_at DESC LIMIT 100`,
      [req.actor.uid]
    );
    res.json({ bookings: rows.map((b) => bookingDto(b)), server_now: serverNow() });
  });

  router.get('/api/v1/bookings/:id', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    res.json({ booking: bookingDto(booking, { items: await itemsFor(pool, booking.id) }), expires_at: bookingDto(booking).expiresAt, server_now: serverNow() });
  });

  // Release a hold the customer no longer wants (frees the slot immediately).
  router.post('/api/v1/bookings/:id/abandon', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    await getOwnBookingOr404(pool, req.params.id, req.actor);
    await abandonHold(pool, req.params.id, req.actor);
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    res.json({ booking: bookingDto(booking), server_now: serverNow() });
  });

  // Payment Element client secret. Ownership checked first; the amount is
  // read from the booking's own snapshot inside createOrReuseIntent.
  router.post('/api/v1/bookings/:id/pay', { auth: 'customer', rateLimitTier: 'payment', schema: { params: IdParam } }, async (req, res) => {
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    res.json({
      client_secret: intent.client_secret ?? null,
      intent_id: intent.id,
      amount_cents: intent.amount,
      currency: booking.currency,
      payment_method_types: intent.payment_method_types ?? ['card'],
      expires_at: bookingDto(booking).expiresAt,
      server_now: serverNow(),
    });
  });

  // Add-to-calendar (.ics) for a booking the caller owns.
  router.get('/api/v1/bookings/:id/ics', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const b = await getOwnBookingOr404(pool, req.params.id, req.actor);
    const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const esc = (t) => String(t).replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//booking-core//EN', 'BEGIN:VEVENT', `UID:${b.id}@booking-core`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(b.starts_at)}`, `DTEND:${stamp(b.ends_at)}`,
      `SUMMARY:${esc(`${ctx.config.venue.name} booking ${b.ref}`)}`, 'END:VEVENT', 'END:VCALENDAR', ''];
    res.type('text/calendar').send(lines.join('\r\n'));
  });

  router.get('/api/v1/bookings/:id/cancel-quote', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    res.json(await quoteCancel(pool, ctx, req.params.id, req.actor));
  });

  router.post('/api/v1/bookings/:id/cancel', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const result = await cancelBooking(pool, ctx, req.params.id, req.actor, {});
    // cancelBooking only decides the amount; money moves through payments.
    if (result.refundAmountCents > 0) {
      await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: result.refundAmountCents, reason: 'customer cancellation', actorId: req.actor.uid, actorRole: req.actor.role });
    }
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    res.json({ booking: bookingDto(booking), refund_amount_cents: result.refundAmountCents, server_now: serverNow() });
  });

  router.post('/api/v1/bookings/:id/edit-quote', { auth: 'customer', schema: { params: IdParam, body: EditChangesSchema } }, async (req, res) => {
    res.json(await quoteEdit(pool, ctx, req.params.id, req.body, req.actor));
  });

  // Apply an edit. A price increase returns an adjustment payment to complete
  // (`payment.client_secret`); a decrease is refunded immediately.
  router.patch('/api/v1/bookings/:id', { auth: 'customer', schema: { params: IdParam, body: EditChangesSchema } }, async (req, res) => {
    const result = await editBooking(pool, ctx, req.params.id, req.body, req.actor);
    let payment = null;
    let refund = null;
    if (result.deltaCents > 0) {
      const { intent } = await createAdjustmentIntent(pool, ctx, adapter, req.params.id, result.deltaCents, 'booking edited');
      payment = { client_secret: intent.client_secret ?? null, intent_id: intent.id, amount_cents: result.deltaCents };
    } else if (result.deltaCents < 0) {
      const r = await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: -result.deltaCents, reason: 'booking edited: price decreased', actorId: req.actor.uid, actorRole: req.actor.role, notifyEvent: null });
      refund = { amount_cents: -result.deltaCents, refund_id: r.refund.id };
    }
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    res.json({ booking: bookingDto(booking, { items: await itemsFor(pool, booking.id) }), delta_cents: result.deltaCents, payment, refund, server_now: serverNow() });
  });
}
