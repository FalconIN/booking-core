// Admin-facing routes (BUILD.md 8.6). Role split: `auth: 'staff'` covers
// view/operate actions (staff qualifies, and so does admin — the router's
// role rank treats admin >= staff); `auth: 'admin'` is reserved for
// refund, delete and settings-changing actions specifically, per 8.4:
// "staff can view and operate bookings but cannot refund, delete or
// change settings."

import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { writeAudit } from '../../lib/audit.js';
import { createBooking, moveBooking, cancelBooking, completeBooking, markNoShow, confirmBookingByStaff, markArrived, quoteCancel } from '../../modules/booking/index.js';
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
    package_key: z.string().min(1).max(500),
    local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    local_start: z.string().regex(/^\d{2}:\d{2}$/),
    guests: z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict(),
    addons: z.array(z.object({ addon_key: z.string().min(1).max(500), selection_quantity: z.number().int().positive().optional(), variants: z.array(z.object({ variant_key: z.string().min(1).max(500), quantity: z.number().int().positive() }).strict()).min(1) }).strict()).optional(),
    notes: z.string().max(2000).optional(),
    dietary_notes: z.string().max(2000).optional(),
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

// How many guests the venue can hold at once: the capacity of every resource
// something is consumed from per guest. A venue whose packages all take whole
// rooms has no such number, and the UI then shows counts without a denominator.
function guestCapacityOf(config) {
  const perGuestResources = new Set(
    config.packages.flatMap((p) => (p.consumes ?? []).filter((c) => c.units === 'per_guest').map((c) => c.resource))
  );
  const total = config.resources
    .filter((r) => perGuestResources.has(r.key) || perGuestResources.has('*'))
    .reduce((n, r) => n + r.capacity, 0);
  return total || null;
}

export function registerAdminRoutes(router, { pool, ctx, adapter }) {
  // --- Today overview --------------------------------------------------------
  router.get('/api/v1/admin/today', { auth: 'staff' }, async (req, res) => {
    const { config } = ctx;
    const today = ctx.time.utcToLocal(ctx.time.now()).localDate;
    const runSheet = await dailyRunSheet(pool, ctx, today);
    const { rows: revenueRows } = await pool.query(
      `SELECT COALESCE(SUM(paid_cents), 0)::int AS revenue FROM bookings WHERE local_date = $1 AND state NOT IN ('cancelled', 'expired')`,
      [today]
    );
    // Where today's money came from, so the figure can be opened up rather
    // than just stared at.
    const { rows: revenueByPackage } = await pool.query(
      `SELECT package_key, count(*)::int AS bookings, COALESCE(SUM(paid_cents), 0)::int AS paid_cents
         FROM bookings WHERE local_date = $1 AND state NOT IN ('cancelled', 'expired')
        GROUP BY package_key ORDER BY COALESCE(SUM(paid_cents), 0) DESC`,
      [today]
    );
    // What actually needs doing, soonest first. Two things were wrong here:
    // it had no date bound, and it excluded no terminal state — but
    // lazilyExpireHolds leaves an expired hold at payment_status 'unpaid', and
    // a cancellation leaves an unpaid booking the same way. So the twenty rows
    // returned were the twenty most recently CREATED dead bookings from months
    // back, and a held booking for tomorrow never appeared at all.
    const { rows: attention } = await pool.query(
      `SELECT id, ref, state, payment_status, package_key, local_date, local_start,
              total_cents, paid_cents, refunded_cents
         FROM bookings
        WHERE local_date >= $1
          AND state NOT IN ('cancelled', 'expired', 'no_show', 'completed')
          AND (state = 'held' OR payment_status IN ('unpaid', 'failed'))
        ORDER BY local_date, local_start LIMIT 20`,
      [today]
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
    // Money still owed on bookings that have not happened yet — the DEPOSIT
    // case: the venue has taken a part-payment and the balance falls due
    // later. `paid_cents > 0` and `confirmed` are what make it that rather
    // than "everything unpaid": without them every untouched hold counted as
    // money owed, which both inflated the figure wildly and repeated the
    // holds already listed under "needs attention". Zero for a venue that
    // always takes full payment.
    const { rows: balances } = await pool.query(
      `SELECT id, ref, local_date, local_start, total_cents, paid_cents,
              (total_cents - paid_cents) AS balance_owing_cents
         FROM bookings
        WHERE local_date >= $1 AND state = 'confirmed'
          AND total_cents > paid_cents AND paid_cents > 0
        ORDER BY local_date, local_start LIMIT 50`,
      [today]
    );
    // The busiest moment of today, not the day's running total. "42 guests of
    // 40 places" was comparing everyone who comes in over twelve hours against
    // how many can be on the course at once, which made an ordinary day look
    // over capacity. An exclusive package holds the whole venue for its
    // duration and buffers whatever its own headcount.
    const peak = (() => {
      const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
      let best = { guests: 0, at: null, exclusive: false };
      for (const probe of runSheet) {
        const m = mins(probe.localStart);
        let guests = 0;
        let exclusive = false;
        for (const b of runSheet) {
          const pkg = config.packages.find((p) => p.key === b.packageKey);
          const from = mins(b.localStart) - (pkg?.buffer_before_min ?? 0);
          const to = mins(b.localStart) + b.durationMin + (pkg?.buffer_after_min ?? 0);
          if (m < from || m >= to) continue;
          if ((pkg?.consumes ?? []).some((c) => c.units === 'all')) {
            exclusive = true;
            guests = Math.max(guests, guestCapacityOf(config) || b.guestsTotal);
          } else guests += b.guestsTotal;
        }
        if (guests > best.guests) best = { guests, at: probe.localStart, exclusive };
      }
      return best;
    })();

    res.json({
      today,
      peak,
      upcomingDays: next7Days,
      slots: [...slotMap.values()],
      bookingsToday: runSheet.length,
      guestsExpected: runSheet.reduce((sum, b) => sum + b.guestsTotal, 0),
      revenueToday: revenueRows[0].revenue,
      revenueByPackage,
      needsAttention: attention,
      balancesDue: balances,
      balanceOwingCents: balances.reduce((sum, b) => sum + Number(b.balance_owing_cents), 0),
    });
  });

  // Who is signed in, for the dashboard to greet them by. Read from the
  // VERIFIED token claims only (hard rule 6) — never from a request body — so
  // this cannot be used to claim someone else's name.
  router.get('/api/v1/admin/me', { auth: 'staff' }, (req, res) => {
    const { uid, email, name } = req.actor;
    res.json({ uid, role: req.actor.role, email: email ?? null, name: name ?? null });
  });

  // --- Dashboard chrome --------------------------------------------------------
  // Everything the admin UI needs to render itself for THIS venue: its name and
  // branding, the packages and states it should offer as filters, and whether
  // food features apply at all. All derived from venue.json, so core carries no
  // venue specifics (hard rule 1) and a new venue needs no admin code.
  router.get('/api/v1/admin/config', { auth: 'staff' }, (req, res) => {
    const { config } = ctx;
    // Which resources are consumed per guest tells us the venue's guest
    // capacity; a venue whose packages all take whole rooms has none, and the
    // UI then shows booking counts without a denominator.
    const guestCapacity = guestCapacityOf(config);

    // "Does this venue do food?" asked of the config rather than of a venue
    // name: a required food choice, a split-across-variants add-on (the
    // choose-N-flavours shape), or any variant carrying dietary tags.
    const hasFoodAddons =
      config.packages.some((p) => p.requires_food_choice) ||
      (config.addons ?? []).some((a) => a.selection === 'split_across_variants' || (a.variants ?? []).some((v) => (v.dietary ?? []).length > 0));

    // The calendar's time axis: the earliest open and latest close across every
    // package's windows and explicit slots, so the grid fits the venue rather
    // than a hardcoded working day. Falls back to 08:00-20:00 for a venue whose
    // availability is expressed in ways this cannot read.
    const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
    const edges = config.packages.flatMap((p) => {
      const rules = [p.availability, ...(p.availability.overrides ?? [])];
      return rules.flatMap((r) => [
        ...(r.windows ?? []).flatMap((w) => [minutes(w.from), minutes(w.to)]),
        ...(r.explicit_slots ?? []).map((s) => minutes(s) + p.duration_min),
        ...(r.explicit_slots ?? []).map((s) => minutes(s)),
      ]);
    });
    const dayWindow = edges.length
      ? { from_min: Math.min(...edges), to_min: Math.min(24 * 60, Math.max(...edges)) }
      : { from_min: 8 * 60, to_min: 20 * 60 };

    res.json({
      venue: { name: config.venue.name, timezone: config.venue.timezone, currency: config.venue.currency },
      branding: config.branding ?? null,
      day_window: dayWindow,
      // Tiers and bundles come with the package so the dashboard can show what
      // was sold by name ("Family Pass", "Concession") rather than by key, and
      // so the new-booking form can offer them. `price_placeholder` marks a
      // package whose figures the venue has not confirmed yet.
      packages: config.packages.map((p) => ({
        key: p.key,
        name: p.name,
        duration_min: p.duration_min,
        // The calendar needs the buffers to work out what a booking really
        // occupies: an exclusive hire holds the venue through them too.
        buffer_before_min: p.buffer_before_min,
        buffer_after_min: p.buffer_after_min,
        pricing_model: p.pricing.model,
        takes_deposit: Boolean(p.deposit),
        price_placeholder: p.price_placeholder === true,
        guests: { min: p.guests.min, max: p.guests.max },
        exclusive: (p.consumes ?? []).some((c) => c.units === 'all'),
        // The resource(s) this package occupies, so a multi-resource venue's
        // dashboard can label a booking by where it is. Deduped, order-preserved.
        resource_keys: [...new Set((p.consumes ?? []).map((c) => c.resource))],
        flat_cents: p.pricing.model === 'flat' ? p.pricing.flat_cents : null,
        tiers: p.pricing.model === 'ticket_tiers'
          ? p.pricing.tiers.map((t) => ({ key: t.key, name: t.name, price_cents: t.price_cents, counts_as: t.counts_as }))
          : null,
        bundles: p.pricing.model === 'ticket_tiers'
          ? (p.pricing.bundles ?? []).map((b) => ({ key: b.key, name: b.name, price_cents: b.price_cents, compositions: b.compositions }))
          : null,
      })),
      // The venue's bookable resources (key → name, with concurrent capacity).
      // A venue with more than one is effectively multi-location; the dashboard
      // shows a resource column only then, so single-resource venues are
      // unchanged. Capacity lets a dashboard show how full each one gets.
      resources: config.resources.map((r) => ({ key: r.key, name: r.name, capacity: r.capacity })),
      addons: (config.addons ?? []).map((a) => ({
        key: a.key,
        name: a.name,
        variants: (a.variants ?? []).map((v) => ({ key: v.key, name: v.name })),
      })),
      has_food_addons: hasFoodAddons,
      guest_capacity: guestCapacity || null,
      // Exactly the values the bookings table allows (the CHECK constraints in
      // 0001_init.sql), so a filter the UI offers can always match something.
      states: ['held', 'confirmed', 'completed', 'expired', 'cancelled', 'no_show'],
      payment_statuses: ['unpaid', 'processing', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'failed'],
    });
  });

  // Everything the calendar draws for a date range, in one call: the bookings
  // with the customer name and what is still owing, plus the blocks that cover
  // any part of the range. Per-slot occupancy is worked out in the client from
  // these rows, so stepping a week does not re-run a query per slot.
  router.get(
    '/api/v1/admin/calendar',
    { auth: 'staff', schema: { query: z.object({ from_date: DateOnly, to_date: DateOnly }).strict() } },
    async (req, res) => {
      const { fromDate, toDate } = req.query;
      const { rows } = await pool.query(
        `SELECT b.id, b.ref, b.state, b.payment_status, b.package_key, b.local_date, b.local_start,
                b.duration_min, b.starts_at, b.ends_at, b.guests_total, b.guests_children,
                b.total_cents, b.paid_cents, b.refunded_cents, b.pricing_snapshot, b.source,
                c.name AS customer_name
           FROM bookings b JOIN customers c ON c.id = b.customer_id
          WHERE b.local_date >= $1 AND b.local_date <= $2
          ORDER BY b.local_date, b.local_start`,
        [fromDate, toDate]
      );
      const bookings = rows.map(({ pricing_snapshot: snap, ...b }) => ({
        ...b,
        deposit_cents: snap?.deposit_cents ?? null,
        balance_owing_cents: Math.max(0, b.total_cents - b.paid_cents),
      }));
      // Blocks are stored as a tstzrange; the calendar needs plain instants to
      // place them, so the bounds come back already split out. Widen by a day
      // either side so one starting the evening before still shows on the day
      // it runs into, whatever the venue's offset from UTC.
      const shiftDays = (date, days) => new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString();
      const { rows: blocks } = await pool.query(
        `SELECT id, resource_key, reason, lower(during) AS from_utc, upper(during) AS to_utc
           FROM blocks WHERE during && tstzrange($1::timestamptz, $2::timestamptz, '[)')
          ORDER BY lower(during)`,
        [shiftDays(fromDate, -1), shiftDays(toDate, 2)]
      );
      res.json({ from_date: fromDate, to_date: toDate, bookings, blocks });
    }
  );

  // --- Bookings table ----------------------------------------------------------
  router.get(
    '/api/v1/admin/bookings',
    {
      auth: 'staff',
      schema: {
        query: z
          .object({
            state: z.string().max(32).optional(),
            payment_status: z.string().max(32).optional(),
            package_key: z.string().max(64).optional(),
            resource_key: z.string().max(64).optional(),
            source: z.string().max(32).optional(),
            from_date: DateOnly.optional(),
            to_date: DateOnly.optional(),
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
      const { state, paymentStatus, packageKey, resourceKey, source, fromDate, toDate, search, limit, offset, sort, dir, format } = req.query;
      const { config } = ctx;
      const conditions = [];
      const params = [];
      const add = (sql, value) => {
        params.push(value);
        conditions.push(sql.replace('?', `$${params.length}`));
      };
      if (state) add('state = ?', state);
      if (paymentStatus) add('payment_status = ?', paymentStatus);
      if (packageKey) add('package_key = ?', packageKey);
      if (resourceKey) {
        // A venue concept, not a column: match every package whose consumes
        // touches this resource (same derivation as the Resource column in
        // /admin/config), then filter bookings by that package set.
        const matching = config.packages.filter((p) => (p.consumes ?? []).some((c) => c.resource === resourceKey)).map((p) => p.key);
        add('package_key = ANY(?)', matching);
      }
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

  router.get('/api/v1/admin/bookings/:id', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT b.*, c.name AS customer_name, c.email AS customer_email, c.phone_e164 AS customer_phone
         FROM bookings b LEFT JOIN customers c ON c.id = b.customer_id
        WHERE b.id = $1`,
      [req.params.id]
    );
    const booking = rows[0];
    if (!booking) throw notFound('booking not found');
    const { rows: items } = await pool.query('SELECT * FROM booking_items WHERE booking_id = $1', [booking.id]);
    const { rows: payments } = await pool.query('SELECT * FROM payments WHERE booking_id = $1 ORDER BY created_at', [booking.id]);
    const { rows: refunds } = await pool.query(
      `SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.booking_id = $1 ORDER BY r.id`,
      [booking.id]
    );
    const auditTimeline = await listAuditLog(pool, { entity: 'bookings', entityId: booking.id, limit: 200 });
    // What cancelling would actually refund, so staff see the policy percentage
    // and any withheld non-refundable deposit BEFORE they confirm. A booking
    // that cannot be cancelled simply has no preview.
    let cancelPreview = null;
    try {
      const q = await quoteCancel(pool, ctx, booking.id, req.actor);
      cancelPreview = { percent: q.percent, refund_cents: q.refundCents, non_refundable_deposit_cents: q.nonRefundableDepositCents ?? 0, hours_before_start: Math.round(q.hoursBeforeStart) };
    } catch { /* not cancellable from this state; the action itself will say why */ }
    res.json({ booking, items, payments, refunds, auditTimeline, cancelPreview });
  });

  router.post(
    '/api/v1/admin/bookings',
    {
      auth: 'staff',
      schema: {
        body: z
          .object({
            package_key: z.string().min(1).max(500),
            local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            local_start: z.string().regex(/^\d{2}:\d{2}$/),
            // Optional because `ticket_tiers` packages derive the guest split
            // from the tickets chosen; price() enforces which one is required.
            guests: z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict().optional(),
            tickets: z.array(z.object({ tier_key: z.string().min(1).max(64), quantity: z.number().int().positive().max(1000) }).strict()).max(20).optional(),
            bundles: z
              .array(z.object({ bundle_key: z.string().min(1).max(64), composition_index: z.number().int().nonnegative().max(9).optional(), quantity: z.number().int().positive().max(1000) }).strict())
              .max(20)
              .optional(),
            addons: z.array(z.unknown()).max(50).optional(),
            notes: z.string().max(2000).optional(),
            customer_id: z.string().uuid().optional(),
            customer: z.object({ name: z.string().max(200).optional(), email: z.string().email().max(254).optional(), phone: z.string().max(30).optional() }).strict().optional(),
            no_expiry: z.boolean().optional(),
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
    '/api/v1/admin/bookings/:id/move',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ changes: EditChangesSchema, reason: z.string().min(1).max(500), waive_delta: z.boolean().optional() }).strict() } },
    async (req, res) => {
      const result = await moveBooking(pool, ctx, req.params.id, req.body.changes, req.actor, { reason: req.body.reason, waiveDelta: req.body.waiveDelta });
      res.json(result);
    }
  );

  // Cancel-with-refund is admin-only: BUILD.md 8.4 — staff "cannot refund".
  router.post(
    '/api/v1/admin/bookings/:id/cancel',
    { auth: 'admin', schema: { params: IdParam, body: z.object({ reason: z.string().min(1).max(500), override_amount_cents: z.number().int().nonnegative().optional() }).strict() } },
    async (req, res) => {
      const result = await cancelBooking(pool, ctx, req.params.id, req.actor, { reason: req.body.reason, overrideAmountCents: req.body.overrideAmountCents });
      if (result.refundAmountCents > 0) {
        await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: result.refundAmountCents, reason: req.body.reason, actorId: req.actor.uid, actorRole: req.actor.role });
      }
      res.json(result);
    }
  );

  router.post(
    '/api/v1/admin/bookings/:id/refund',
    { auth: 'admin', schema: { params: IdParam, body: z.object({ amount_cents: z.number().int().positive(), reason: z.string().min(1).max(500) }).strict() } },
    async (req, res) => {
      const result = await createRefund(pool, ctx, adapter, { bookingId: req.params.id, amountCents: req.body.amountCents, reason: req.body.reason, actorId: req.actor.uid, actorRole: req.actor.role });
      res.json(result);
    }
  );

  router.post(
    '/api/v1/admin/bookings/:id/manual-payment',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ amount_cents: z.number().int().positive(), method: z.enum(['cash', 'eftpos', 'bank_transfer']), reason: z.string().max(500).optional() }).strict() } },
    async (req, res) => {
      const result = await recordManualPayment(pool, ctx, { bookingId: req.params.id, amountCents: req.body.amountCents, method: req.body.method, actorId: req.actor.uid, actorRole: req.actor.role, reason: req.body.reason });
      res.status(201).json(result);
    }
  );

  router.post('/api/v1/admin/bookings/:id/confirm', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json({ booking: await confirmBookingByStaff(pool, req.params.id, req.actor) });
  });

  router.post('/api/v1/admin/bookings/:id/arrived', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json({ booking: await markArrived(pool, req.params.id, req.actor) });
  });

  router.post('/api/v1/admin/bookings/:id/complete', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json(await completeBooking(pool, req.params.id, req.actor));
  });

  router.post('/api/v1/admin/bookings/:id/no-show', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json(await markNoShow(pool, req.params.id, req.actor));
  });

  router.post(
    '/api/v1/admin/bookings/:id/note',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ note: z.string().min(1).max(500).max(2000) }).strict() } },
    async (req, res) => {
      res.json(await addBookingNote(pool, req.params.id, req.body.note, req.actor));
    }
  );

  router.post('/api/v1/admin/bookings/:id/resend-confirmation', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    ctx.bus?.emit('booking.confirmed', { bookingId: req.params.id });
    await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'confirmation_resent', entity: 'bookings', entityId: req.params.id });
    res.json({ queued: true });
  });

  // --- Blocks ------------------------------------------------------------------
  router.get('/api/v1/admin/blocks', { auth: 'staff', schema: { query: z.object({ from_utc: z.string().max(40), to_utc: z.string().max(40) }).strict() } }, async (req, res) => {
    res.json({ blocks: await listBlocks(pool, req.query) });
  });

  router.post(
    '/api/v1/admin/blocks',
    { auth: 'admin', schema: { body: z.object({ resource_key: z.string().max(64).nullable().optional(), from_utc: z.string().max(40), to_utc: z.string().max(40), reason: z.string().min(1).max(500) }).strict() } },
    async (req, res) => {
      const block = await createBlock(pool, { ...req.body, createdBy: req.actor.uid });
      await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'block_created', entity: 'blocks', entityId: block.id, after: block });
      res.status(201).json({ block });
    }
  );

  router.delete('/api/v1/admin/blocks/:id', { auth: 'admin', schema: { params: IdParam } }, async (req, res) => {
    await deleteBlock(pool, req.params.id);
    await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'block_deleted', entity: 'blocks', entityId: req.params.id });
    res.status(204).send();
  });

  // --- Customers -----------------------------------------------------------
  router.get('/api/v1/admin/customers', { auth: 'staff', schema: { query: z.object({ search: z.string().max(100).optional(), ...PageQuery }).strict() } }, async (req, res) => {
    res.json({ customers: await listCustomers(pool, req.query) });
  });

  router.get('/api/v1/admin/customers/:id', { auth: 'staff', schema: { params: IdParam } }, async (req, res) => {
    res.json(await getCustomerDetail(pool, req.params.id));
  });

  router.patch(
    '/api/v1/admin/customers/:id',
    { auth: 'staff', schema: { params: IdParam, body: z.object({ name: z.string().min(1).max(200).optional(), email: z.string().email().max(254).optional(), phone: z.string().min(1).max(30).optional() }).strict() } },
    async (req, res) => {
      res.json(await correctCustomer(pool, req.params.id, req.body, req.actor));
    }
  );

  router.get('/api/v1/admin/customers/:id/export', { auth: 'admin', schema: { params: IdParam } }, async (req, res) => {
    const data = await exportCustomerData(pool, req.params.id);
    await writeAudit(pool, { actorId: req.actor.uid, actorRole: req.actor.role, action: 'customer_exported', entity: 'customers', entityId: req.params.id });
    res.json(data);
  });

  router.post('/api/v1/admin/customers/:id/anonymise', { auth: 'admin', schema: { params: IdParam } }, async (req, res) => {
    res.json(await anonymiseCustomer(pool, req.params.id, req.actor));
  });

  // --- Reports -----------------------------------------------------------------
  router.get('/api/v1/admin/reports/run-sheet', { auth: 'staff', schema: { query: z.object({ date: DateOnly }).strict() } }, async (req, res) => {
    res.json({ runSheet: await dailyRunSheet(pool, ctx, req.query.date) });
  });

  router.get('/api/v1/admin/reports/food-prep', { auth: 'staff', schema: { query: z.object({ date: DateOnly }).strict() } }, async (req, res) => {
    res.json(await foodPrepReport(pool, ctx, req.query.date));
  });

  router.get(
    '/api/v1/admin/reports/revenue',
    { auth: 'staff', schema: { query: z.object({ from_date: DateOnly, to_date: DateOnly, group_by: z.enum(['day', 'week', 'month']).default('day') }).strict() } },
    async (req, res) => {
      res.json({ revenue: await revenueSummary(pool, ctx, req.query) });
    }
  );

  // --- Audit log (admin only — BUILD.md 8.6) ------------------------------
  router.get(
    '/api/v1/admin/audit-log',
    { auth: 'admin', schema: { query: z.object({ actor_id: z.string().max(128).optional(), entity: z.string().max(64).optional(), from_date: z.string().max(40).optional(), to_date: z.string().max(40).optional(), ...PageQuery }).strict() } },
    async (req, res) => {
      res.json({ entries: await listAuditLog(pool, req.query) });
    }
  );
}
