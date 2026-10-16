// Customer-facing booking routes (BUILD.md section 11's flow backend).
// Every route here is `auth: 'customer'` and reads req.actor.uid (verified
// claims) — never a client-supplied id — to resolve "my own bookings".
// Ownership for a specific :id is additionally enforced inside the booking
// module itself (quoteEdit/editBooking/quoteCancel/cancelBooking all check
// it), so this is defense in depth, not the only layer.

import { z } from 'zod';
import { notFound, badRequest, forbidden } from '../../lib/errors.js';
import { createOrReuseIntent, createRefund } from '../../modules/payments/index.js';
import { requestHold, quoteEdit, editBooking, quoteCancel, cancelBooking } from '../../modules/booking/index.js';

const IdParam = z.object({ id: z.string().uuid() }).strict();
const GuestsSchema = z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict();
const AddonSelectionSchema = z
  .object({
    addonKey: z.string().min(1).max(64),
    selectionQuantity: z.number().int().positive().optional(),
    variants: z.array(z.object({ variantKey: z.string().min(1).max(64), quantity: z.number().int().positive() }).strict()).min(1).max(50),
  })
  .strict();

const CreateBookingSchema = z
  .object({
    packageKey: z.string().min(1).max(64),
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    localStart: z.string().regex(/^\d{2}:\d{2}$/),
    guests: GuestsSchema,
    addons: z.array(AddonSelectionSchema).max(50).optional(),
    notes: z.string().max(2000).optional(),
    dietaryNotes: z.string().max(2000).optional(),
    idempotencyKey: z.string().min(1).max(128),
    // Abuse controls: `website` is a honeypot (hidden in the form; a human leaves it empty), `botToken` feeds the optional bot-check hook.
    website: z.string().max(200).optional(),
    botToken: z.string().max(2048).optional(),
  })
  .strict();

const EditChangesSchema = CreateBookingSchema.omit({ idempotencyKey: true }).partial().strict();

async function getOwnBookingOr404(pool, bookingId, actor) {
  const { rows } = await pool.query(
    `SELECT b.* FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.id = $1 AND c.auth_uid = $2`,
    [bookingId, actor.uid]
  );
  if (!rows[0]) throw notFound('booking not found');
  return rows[0];
}

export function registerCustomerBookingRoutes(router, { pool, ctx, adapter, botCheck = { enabled: false, verify: async () => true } }) {
  router.post('/api/bookings', { auth: 'customer', rateLimitTier: 'hold', schema: { body: CreateBookingSchema } }, async (req, res) => {
    const { website, botToken, ...input } = req.body;
    if (website) throw badRequest('Invalid request'); // honeypot filled: a bot
    if (!(await botCheck.verify({ token: botToken, ip: req.ip }))) throw forbidden('Bot check failed');
    const result = await requestHold(pool, ctx, { ...input, source: 'web' }, req.actor, { ip: req.ip });
    res.status(201).json(result);
  });

  router.get('/api/bookings', { auth: 'customer' }, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT b.* FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.auth_uid = $1 ORDER BY b.created_at DESC LIMIT 100`,
      [req.actor.uid]
    );
    res.json({ bookings: rows });
  });

  router.get('/api/bookings/:id', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    // Bug 7: a held booking reports the same canonical expires_at/server_now
    // pair as the hold-creation response, so every screen's countdown agrees.
    res.json({
      booking,
      expires_at: booking.state === 'held' && booking.hold_expires_at ? booking.hold_expires_at.toISOString() : null,
      server_now: ctx.time.now().toUTC().toISO(),
    });
  });

  // Payment Element client secret. Ownership checked first; the amount is
  // read from the booking's own snapshot inside createOrReuseIntent.
  router.post('/api/bookings/:id/pay', { auth: 'customer', rateLimitTier: 'payment', schema: { params: IdParam } }, async (req, res) => {
    const booking = await getOwnBookingOr404(pool, req.params.id, req.actor);
    const { intent } = await createOrReuseIntent(pool, ctx, adapter, booking.id);
    res.json({ clientSecret: intent.client_secret ?? null, intentId: intent.id, expires_at: booking.hold_expires_at?.toISOString() ?? null, server_now: ctx.time.now().toUTC().toISO() });
  });

  // Add-to-calendar (.ics) for a confirmed booking the caller owns.
  router.get('/api/bookings/:id/ics', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const b = await getOwnBookingOr404(pool, req.params.id, req.actor);
    const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const esc = (t) => String(t).replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//booking-core//EN', 'BEGIN:VEVENT', `UID:${b.id}@booking-core`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(b.starts_at)}`, `DTEND:${stamp(b.ends_at)}`,
      `SUMMARY:${esc(`${ctx.config.venue.name} booking ${b.ref}`)}`, 'END:VEVENT', 'END:VCALENDAR', ''];
    res.type('text/calendar').send(lines.join('\r\n'));
  });

  router.get('/api/bookings/:id/cancel-quote', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const quote = await quoteCancel(pool, ctx, req.params.id, req.actor);
    res.json(quote);
  });

  router.post('/api/bookings/:id/cancel', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const result = await cancelBooking(pool, ctx, req.params.id, req.actor, {});
    // cancelBooking only decides the amount; money moves through payments.
    if (result.refundAmountCents > 0) {
      await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: result.refundAmountCents, reason: 'customer cancellation', actorId: req.actor.uid, actorRole: req.actor.role });
    }
    res.json(result);
  });

  router.post('/api/bookings/:id/edit-quote', { auth: 'customer', schema: { params: IdParam, body: EditChangesSchema } }, async (req, res) => {
    const quote = await quoteEdit(pool, ctx, req.params.id, req.body, req.actor);
    res.json(quote);
  });

  router.patch('/api/bookings/:id', { auth: 'customer', schema: { params: IdParam, body: EditChangesSchema } }, async (req, res) => {
    const result = await editBooking(pool, ctx, req.params.id, req.body, req.actor);
    res.json(result);
  });
}

export { CreateBookingSchema, EditChangesSchema };
