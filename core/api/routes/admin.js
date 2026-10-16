// Admin-facing routes (BUILD.md 8.6). Role split: `auth: 'staff'` covers
// view/operate actions (staff qualifies, and so does admin — the router's
// role rank treats admin >= staff); `auth: 'admin'` is reserved for
// refund, delete and settings-changing actions specifically, per 8.4:
// "staff can view and operate bookings but cannot refund, delete or
// change settings."

import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { writeAudit } from '../../lib/audit.js';
import { createBooking, moveBooking, cancelBooking, completeBooking, markNoShow } from '../../modules/booking/index.js';
import { createRefund, recordManualPayment } from '../../modules/payments/index.js';
import { dailyRunSheet, foodPrepReport, revenueSummary } from '../../modules/admin/reports.js';
import { createBlock, listBlocks, deleteBlock } from '../../modules/admin/blocks.js';
import { listAuditLog } from '../../modules/admin/audit.js';
import { listCustomers, getCustomerDetail, exportCustomerData, anonymiseCustomer, correctCustomer } from '../../modules/customers/index.js';
import { addBookingNote } from '../../modules/admin/notes.js';
import { toCsv } from '../../modules/admin/csv.js';

const IdParam = z.object({ id: z.string().uuid() }).strict();
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PageQuery = { limit: z.coerce.number().int().positive().max(200).default(50), offset: z.coerce.number().int().nonnegative().default(0) };

const EditChangesSchema = z
  .object({
    packageKey: z.string().min(1).max(500),
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    localStart: z.string().regex(/^\d{2}:\d{2}$/),
    guests: z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict(),
    addons: z.array(z.object({ addonKey: z.string().min(1).max(500), selectionQuantity: z.number().int().positive().optional(), variants: z.array(z.object({ variantKey: z.string().min(1).max(500), quantity: z.number().int().positive() }).strict()).min(1) }).strict()).optional(),
    notes: z.string().max(2000).optional(),
    dietaryNotes: z.string().max(2000).optional(),
  })
  .partial()
  .strict();

// Whitelist: the sort key reaches SQL as an identifier, so it is never taken
// from the client verbatim.
const BOOKING_SORT_COLUMNS = {
  created_at: 'created_at',
  local_date: 'local_date',
  state: 'state',
  payment_status: 'payment_status',
  total_cents: 'total_cents',
  guests_total: 'guests_total',
  ref: 'ref',
};

export function registerAdminRoutes(router, { pool, ctx, adapter }) {
  // --- Today overview --------------------------------------------------------
  router.get('/api/admin/today', { auth: 'staff' }, async (req, res) => {
    const today = ctx.time.utcToLocal(ctx.time.now()).localDate;
    const runSheet = await dailyRunSheet(pool, ctx, today);
    const { rows: revenueRows } = await pool.query(
      `SELECT COALESCE(SUM(paid_cents), 0)::int AS revenue FROM bookings WHERE local_date = $1 AND state NOT IN ('cancelled', 'expired')`,
      [today]
    );
    const { rows: attention } = await pool.query(
      `SELECT id, ref, state, payment_status, local_date, local_start FROM bookings
         WHERE state = 'held' OR payment_status IN ('unpaid', 'failed') ORDER BY created_at DESC LIMIT 20`
    );
    const { rows: next7Days } = await pool.query(
      `SELECT local_date, count(*)::int AS bookings, COALESCE(SUM(guests_total), 0)::int AS guests FROM bookings
         WHERE local_date > $1 AND local_date <= ($1::date + 7) AND state IN ('held', 'confirmed') GROUP BY local_date ORDER BY local_date`,
      [today]
    );
    const slotMap = new Map();
    for (const b of runSheet) {
      const slot = slotMap.get(b.localStart) ?? { localStart: b.localStart, bookings: 0, guests: 0 };
      slot.bookings += 1;
      slot.guests += b.guestsTotal;
      slotMap.set(b.localStart, slot);
    }
    res.json({
      today,
      next7Days,
      slots: [...slotMap.values()],
      bookingsToday: runSheet.length,
      guestsExpected: runSheet.reduce((sum, b) => sum + b.guestsTotal, 0),
      revenueToday: revenueRows[0].revenue,
      needsAttention: attention,
    });
  });

  // --- Bookings table ----------------------------------------------------------
  router.get(
    '/api/admin/bookings',
    {
      auth: 'staff',
      schema: {
        query: z
          .object({
            state: z.string().max(32).optional(),
            paymentStatus: z.string().max(32).optional(),
            packageKey: z.string().max(64).optional(),
            source: z.string().max(32).optional(),
            fromDate: DateOnly.optional(),
            toDate: DateOnly.optional(),
            search: z.string().max(100).optional(),
            sort: z.enum(Object.keys(BOOKING_SORT_COLUMNS)).default('created_at'),
            dir: z.enum(['asc', 'desc']).default('desc'),
            format: z.enum(['json', 'csv']).default('json'),
            ...PageQuery,
          })
          .strict(),
      },
    },
    async (req, res) => {
      const { state, paymentStatus, packageKey, source, fromDate, toDate, search, limit, offset, sort, dir, format } = req.query;
      const conditions = [];
      const params = [];
      const add = (sql, value) => {
        params.push(value);
        conditions.push(sql.replace('?', `$${params.length}`));
      };
      if (state) add('state = ?', state);
      if (paymentStatus) add('payment_status = ?', paymentStatus);
      if (packageKey) add('package_key = ?', packageKey);
      if (source) add('source = ?', source);
      if (fromDate) add('local_date >= ?', fromDate);
      if (toDate) add('local_date <= ?', toDate);
      if (search) {
        params.push(`%${search}%`);
        conditions.push(`(ref ILIKE $${params.length} OR id IN (SELECT id FROM bookings b2 JOIN customers c ON c.id = b2.customer_id WHERE c.name ILIKE $${params.length} OR c.email ILIKE $${params.length} OR c.phone_e164 ILIKE $${params.length}))`);
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      params.push(limit, offset);
      const { rows } = await pool.query(
        `SELECT * FROM bookings ${where} ORDER BY ${BOOKING_SORT_COLUMNS[sort]} ${dir === 'asc' ? 'ASC' : 'DESC'}, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      if (format === 'csv') {
        res.type('text/csv').send(toCsv(rows, ['ref', 'state', 'payment_status', 'package_key', 'local_date', 'local_start', 'guests_total', 'total_cents', 'paid_cents', 'refunded_cents', 'source', 'created_at']));
        return;
      }
      res.json({ bookings: rows });
    }
  );

  router.get('/api/admin/bookings/:id', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM bookings WHERE id = $1', [req.params.id]);
    const booking = rows[0];
    if (!booking) throw notFound('booking not found');
    const { rows: items } = await pool.query('SELECT * FROM booking_items WHERE booking_id = $1', [booking.id]);
    const { rows: payments } = await pool.query('SELECT * FROM payments WHERE booking_id = $1 ORDER BY created_at', [booking.id]);
    const { rows: refunds } = await pool.query(
      `SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.booking_id = $1 ORDER BY r.id`,
      [booking.id]
    );
    const auditTimeline = await listAuditLog(pool, { entity: 'bookings', entityId: booking.id, limit: 200 });
    res.json({ booking, items, payments, refunds, auditTimeline });
  });

  router.post(
    '/api/admin/bookings',
    {
      auth: 'staff',
      schema: {
        body: z
          .object({
            packageKey: z.string().min(1).max(500),
            localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            localStart: z.string().regex(/^\d{2}:\d{2}$/),
            guests: z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict(),
            addons: z.array(z.unknown()).max(50).optional(),
            notes: z.string().max(2000).optional(),
            customerId: z.string().uuid().optional(),
            customer: z.object({ name: z.string().max(200).optional(), email: z.string().email().max(254).optional(), phone: z.string().max(30).optional() }).strict().optional(),
            noExpiry: z.boolean().optional(),
          })
          .strict(),
      },
    },
    async (req, res) => {
      const result = await createBooking(pool, ctx, { ...req.body, source: 'admin' }, req.actor);
      await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'booking_created_by_admin', entity: 'bookings', entityId: result.booking.id, after: { ref: result.booking.ref, packageKey: req.body.packageKey, localDate: req.body.localDate, localStart: req.body.localStart } });
      res.status(201).json(result);
    }
  );

  router.post(
    '/api/admin/bookings/:id/move',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ changes: EditChangesSchema, reason: z.string().min(1).max(500), waiveDelta: z.boolean().optional() }).strict() } },
    async (req, res) => {
      const result = await moveBooking(pool, ctx, req.params.id, req.body.changes, req.actor, { reason: req.body.reason, waiveDelta: req.body.waiveDelta });
      res.json(result);
    }
  );

  // Cancel-with-refund is admin-only: BUILD.md 8.4 — staff "cannot refund".
  router.post(
    '/api/admin/bookings/:id/cancel',
    { auth: 'admin', schema: { params: IdParam, body: z.object({ reason: z.string().min(1).max(500), overrideAmountCents: z.number().int().nonnegative().optional() }).strict() } },
    async (req, res) => {
      const result = await cancelBooking(pool, ctx, req.params.id, req.actor, { reason: req.body.reason, overrideAmountCents: req.body.overrideAmountCents });
      if (result.refundAmountCents > 0) {
        await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: result.refundAmountCents, reason: req.body.reason, actorId: req.actor.uid, actorRole: req.actor.role });
      }
      res.json(result);
    }
  );

  router.post(
    '/api/admin/bookings/:id/refund',
    { auth: 'admin', schema: { params: IdParam, body: z.object({ amountCents: z.number().int().positive(), reason: z.string().min(1).max(500) }).strict() } },
    async (req, res) => {
      const result = await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: req.body.amountCents, reason: req.body.reason, actorId: req.actor.uid, actorRole: req.actor.role });
      res.json(result);
    }
  );

  router.post(
    '/api/admin/bookings/:id/manual-payment',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ amountCents: z.number().int().positive(), method: z.enum(['cash', 'eftpos', 'bank_transfer']), reason: z.string().max(500).optional() }).strict() } },
    async (req, res) => {
      const result = await recordManualPayment(pool, ctx, { bookingId: req.params.id, amountCents: req.body.amountCents, method: req.body.method, actorId: req.actor.uid, actorRole: req.actor.role, reason: req.body.reason });
      res.status(201).json(result);
    }
  );

  router.post('/api/admin/bookings/:id/complete', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json(await completeBooking(pool, req.params.id, req.actor));
  });

  router.post('/api/admin/bookings/:id/no-show', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json(await markNoShow(pool, req.params.id, req.actor));
  });

  router.post(
    '/api/admin/bookings/:id/note',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ note: z.string().min(1).max(500).max(2000) }).strict() } },
    async (req, res) => {
      res.json(await addBookingNote(pool, req.params.id, req.body.note, req.actor));
    }
  );

  router.post('/api/admin/bookings/:id/resend-confirmation', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    ctx.bus?.emit('booking.confirmed', { bookingId: req.params.id });
    await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'confirmation_resent', entity: 'bookings', entityId: req.params.id });
    res.json({ queued: true });
  });

  // --- Blocks ------------------------------------------------------------------
  router.get('/api/admin/blocks', { auth: 'staff', schema: { query: z.object({ fromUtc: z.string().max(40), toUtc: z.string().max(40) }).strict() } }, async (req, res) => {
    res.json({ blocks: await listBlocks(pool, req.query) });
  });

  router.post(
    '/api/admin/blocks',
    { auth: 'admin', schema: { body: z.object({ resourceKey: z.string().max(64).nullable().optional(), fromUtc: z.string().max(40), toUtc: z.string().max(40), reason: z.string().min(1).max(500) }).strict() } },
    async (req, res) => {
      const block = await createBlock(pool, { ...req.body, createdBy: req.actor.uid });
      await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'block_created', entity: 'blocks', entityId: block.id, after: block });
      res.status(201).json({ block });
    }
  );

  router.delete('/api/admin/blocks/:id', { auth: 'admin', schema: { params: IdParam } }, async (req, res) => {
    await deleteBlock(pool, req.params.id);
    await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'block_deleted', entity: 'blocks', entityId: req.params.id });
    res.status(204).send();
  });

  // --- Customers -----------------------------------------------------------
  router.get('/api/admin/customers', { auth: 'staff', schema: { query: z.object({ search: z.string().max(100).optional(), ...PageQuery }).strict() } }, async (req, res) => {
    res.json({ customers: await listCustomers(pool, req.query) });
  });

  router.get('/api/admin/customers/:id', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json(await getCustomerDetail(pool, req.params.id));
  });

  router.patch(
    '/api/admin/customers/:id',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ name: z.string().min(1).max(200).optional(), email: z.string().email().max(254).optional(), phone: z.string().min(1).max(30).optional() }).strict() } },
    async (req, res) => {
      res.json(await correctCustomer(pool, req.params.id, req.body, req.actor));
    }
  );

  router.get('/api/admin/customers/:id/export', { auth: 'admin', schema: { params: IdParam } }, async (req, res) => {
    const data = await exportCustomerData(pool, req.params.id);
    await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'customer_exported', entity: 'customers', entityId: req.params.id });
    res.json(data);
  });

  router.post('/api/admin/customers/:id/anonymise', { auth: 'admin', schema: { params: IdParam } }, async (req, res) => {
    res.json(await anonymiseCustomer(pool, req.params.id, req.actor));
  });

  // --- Reports -----------------------------------------------------------------
  router.get('/api/admin/reports/run-sheet', { auth: 'staff', schema: { query: z.object({ date: DateOnly }).strict() } }, async (req, res) => {
    res.json({ runSheet: await dailyRunSheet(pool, ctx, req.query.date) });
  });

  router.get('/api/admin/reports/food-prep', { auth: 'staff', schema: { query: z.object({ date: DateOnly }).strict() } }, async (req, res) => {
    res.json(await foodPrepReport(pool, ctx, req.query.date));
  });

  router.get(
    '/api/admin/reports/revenue',
    { auth: 'staff', schema: { query: z.object({ fromDate: DateOnly, toDate: DateOnly, groupBy: z.enum(['day', 'week', 'month']).default('day') }).strict() } },
    async (req, res) => {
      res.json({ revenue: await revenueSummary(pool, ctx, req.query) });
    }
  );

  // --- Audit log (admin only — BUILD.md 8.6) ------------------------------
  router.get(
    '/api/admin/audit-log',
    { auth: 'admin', schema: { query: z.object({ actorId: z.string().max(128).optional(), entity: z.string().max(64).optional(), fromDate: z.string().max(40).optional(), toDate: z.string().max(40).optional(), ...PageQuery }).strict() } },
    async (req, res) => {
      res.json({ entries: await listAuditLog(pool, req.query) });
    }
  );
}
