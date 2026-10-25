// Public representations. Customer-facing responses never expose internal
// columns (customer_id, created_by, config_hash, version, raw pricing
// snapshot, hold_expires_at under its storage name). Keys are camelCase here
// and become snake_case on the wire (core/lib/case.js).

const hhmm = (t) => String(t).slice(0, 5);
const iso = (d) => (d ? new Date(d).toISOString() : null);

export function bookingDto(row, { items = null, serverNow = null } = {}) {
  const snap = row.pricing_snapshot ?? {};
  return {
    id: row.id,
    ref: row.ref,
    state: row.state,
    paymentStatus: row.payment_status,
    packageKey: row.package_key,
    startsAt: iso(row.starts_at),
    endsAt: iso(row.ends_at),
    localDate: String(row.local_date).slice(0, 10),
    localStart: hhmm(row.local_start),
    durationMin: row.duration_min,
    guests: { adults: row.guests_total - row.guests_children, children: row.guests_children, total: row.guests_total },
    notes: row.notes ?? null,
    dietaryNotes: row.dietary_notes ?? null,
    totalCents: row.total_cents,
    paidCents: row.paid_cents,
    refundedCents: row.refunded_cents,
    currency: row.currency,
    // The one hold deadline (bug 7): identical wherever a hold is returned.
    expiresAt: row.state === 'held' && row.hold_expires_at ? iso(row.hold_expires_at) : null,
    pricing: {
      lines: snap.lines ?? [],
      subtotalCents: snap.subtotal_cents ?? null,
      taxCents: snap.tax_cents ?? 0,
      totalCents: snap.total_cents ?? row.total_cents,
      chargeNowCents: snap.charge_now_cents ?? null,
      collectOnArrivalCents: snap.collect_on_arrival_cents ?? 0,
    },
    items: items
      ? items.map((i) => ({ addonKey: i.addon_key, variantKey: i.variant_key, quantity: i.quantity, unitPriceCents: i.unit_price_cents, chargeAt: i.charge_at, lineTotalCents: i.line_total_cents }))
      : undefined,
    serverNow,
    createdAt: iso(row.created_at),
    confirmedAt: iso(row.confirmed_at),
    cancelledAt: iso(row.cancelled_at),
    cancelReason: row.cancel_reason ?? null,
  };
}
