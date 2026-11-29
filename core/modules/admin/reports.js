// Admin reports (BUILD.md 8.6). Read-only — this module never writes
// anything. All three are printable/CSV-friendly in shape (flat arrays of
// plain objects), formatting is a UI concern.

import { getPackage } from '../catalogue/index.js';

const ACTIVE_STATES = ['held', 'confirmed'];

function formatLocalDate(value) {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

// By slot, with guest counts, package, notes, dietary flags, and
// "collect on arrival" amounts — read straight from each booking's own
// frozen pricing_snapshot, never recomputed from current config.
export async function dailyRunSheet(pool, ctx, localDate) {
  // The desk works this list with a phone in one hand: who is coming, how to
  // reach them, and whether they are already here. `duration_min` is here so
  // the overview can work out peak occupancy from the same rows.
  const { rows } = await pool.query(
    `SELECT b.id, b.ref, b.local_start, b.package_key, b.duration_min, b.guests_total, b.guests_children,
            b.notes, b.dietary_notes, b.pricing_snapshot, b.arrived_at,
            c.name AS customer_name, c.phone_e164 AS customer_phone
       FROM bookings b JOIN customers c ON c.id = b.customer_id
      WHERE b.local_date = $1 AND b.state = ANY($2) ORDER BY b.local_start, b.ref`,
    [localDate, ACTIVE_STATES]
  );
  return rows.map((r) => ({
    id: r.id,
    ref: r.ref,
    localStart: r.local_start.slice(0, 5),
    packageKey: r.package_key,
    packageName: getPackage(ctx.config, r.package_key)?.name ?? r.package_key,
    durationMin: r.duration_min,
    guestsTotal: r.guests_total,
    guestsChildren: r.guests_children,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    arrived: Boolean(r.arrived_at),
    notes: r.notes,
    dietaryNotes: r.dietary_notes,
    collectOnArrivalCents: r.pricing_snapshot.collect_on_arrival_cents ?? 0,
  }));
}

// Bug 8 ("whole-venue-null-food-not-malformed") + bug 9
// ("multi-flavour-rows-aggregate"): aggregation is SUM(quantity) over
// booking_items, grouped by slot/addon/variant — never string-parsed, one
// row per variant already guaranteed at booking time. A booking is
// malformed ONLY if its package requires a food choice and has zero item
// rows; a package that doesn't require one is valid with no rows at all.
export async function foodPrepReport(pool, ctx, localDate) {
  const { rows: aggRows } = await pool.query(
    `SELECT b.local_start, bi.addon_key, bi.variant_key, SUM(bi.quantity)::int AS quantity
       FROM booking_items bi
       JOIN bookings b ON b.id = bi.booking_id
       WHERE b.local_date = $1 AND b.state = ANY($2)
       GROUP BY b.local_start, bi.addon_key, bi.variant_key
       ORDER BY b.local_start, bi.addon_key, bi.variant_key`,
    [localDate, ACTIVE_STATES]
  );

  const { rows: bookingRows } = await pool.query(
    `SELECT b.id, b.ref, b.package_key, b.local_start, COUNT(bi.id)::int AS item_count
       FROM bookings b LEFT JOIN booking_items bi ON bi.booking_id = b.id
       WHERE b.local_date = $1 AND b.state = ANY($2)
       GROUP BY b.id, b.ref, b.package_key, b.local_start`,
    [localDate, ACTIVE_STATES]
  );

  const malformedBookings = bookingRows
    .filter((b) => getPackage(ctx.config, b.package_key)?.requires_food_choice && b.item_count === 0)
    .map((b) => ({ ref: b.ref, packageKey: b.package_key, localStart: b.local_start.slice(0, 5) }));

  return {
    aggregated: aggRows.map((r) => ({ localStart: r.local_start.slice(0, 5), addonKey: r.addon_key, variantKey: r.variant_key, quantity: r.quantity })),
    malformedBookings,
  };
}

// By day, week, month and package, with refunds and the GST component if
// the venue is GST-registered — both read from each booking's own
// pricing_snapshot (frozen at booking time), never recomputed.
export async function revenueSummary(pool, ctx, { fromDate, toDate, groupBy = 'day' }) {
  const dateTrunc = { day: 'local_date', week: "date_trunc('week', local_date)::date", month: "date_trunc('month', local_date)::date" }[groupBy];
  if (!dateTrunc) throw new TypeError(`unknown groupBy "${groupBy}"`);

  const { rows } = await pool.query(
    `SELECT ${dateTrunc} AS period, package_key,
            SUM(total_cents)::int AS total_cents,
            SUM(paid_cents)::int AS paid_cents,
            SUM(refunded_cents)::int AS refunded_cents,
            SUM((pricing_snapshot->>'tax_cents')::int)::int AS tax_cents,
            count(*)::int AS booking_count
       FROM bookings
       WHERE local_date >= $1 AND local_date <= $2 AND state NOT IN ('cancelled', 'expired')
       GROUP BY period, package_key
       ORDER BY period, package_key`,
    [fromDate, toDate]
  );
  return rows.map((r) => ({
    period: formatLocalDate(r.period),
    packageKey: r.package_key,
    totalCents: r.total_cents,
    paidCents: r.paid_cents,
    refundedCents: r.refunded_cents,
    taxCents: ctx.config.tax.gst_registered ? r.tax_cents : 0,
    bookingCount: r.booking_count,
  }));
}
