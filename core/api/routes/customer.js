// Customer-facing booking routes (BUILD.md section 11's flow backend).
// Every route here is `auth: 'customer'` and reads req.actor.uid (verified
// claims) — never a client-supplied id — to resolve "my own bookings".
// Ownership for a specific :id is additionally enforced inside the booking
// module itself (quoteEdit/editBooking/quoteCancel/cancelBooking all check
// it), so this is defense in depth, not the only layer.

import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { requestHold, quoteEdit, editBooking, quoteCancel, cancelBooking } from '../../modules/booking/index.js';

const IdParam = z.object({ id: z.string().uuid() }).strict();
const GuestsSchema = z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict();
const AddonSelectionSchema = z
  .object({
    addonKey: z.string().min(1),
    selectionQuantity: z.number().int().positive().optional(),
    variants: z.array(z.object({ variantKey: z.string().min(1), quantity: z.number().int().positive() }).strict()).min(1),
  })
  .strict();

const CreateBookingSchema = z
  .object({
    packageKey: z.string().min(1),
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    localStart: z.string().regex(/^\d{2}:\d{2}$/),
    guests: GuestsSchema,
    addons: z.array(AddonSelectionSchema).optional(),
    notes: z.string().max(2000).optional(),
    dietaryNotes: z.string().max(2000).optional(),
    idempotencyKey: z.string().min(1),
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

export function registerCustomerBookingRoutes(router, { pool, ctx }) {
  router.post('/api/bookings', { auth: 'customer', rateLimitTier: 'hold', schema: { body: CreateBookingSchema } }, async (req, res) => {
    const result = await requestHold(pool, ctx, { ...req.body, source: 'web' }, req.actor, { ip: req.ip });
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
    res.json({ booking });
  });

  router.get('/api/bookings/:id/cancel-quote', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const quote = await quoteCancel(pool, ctx, req.params.id, req.actor);
    res.json(quote);
  });

  router.post('/api/bookings/:id/cancel', { auth: 'customer', schema: { params: IdParam } }, async (req, res) => {
    const result = await cancelBooking(pool, ctx, req.params.id, req.actor, {});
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
