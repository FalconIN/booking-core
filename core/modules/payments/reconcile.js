// Reconciliation (BUILD.md 8.3): lists bookings whose paid_cents disagree with
// what the payment provider says was actually captured (plus manual payments).
// Read-only unless `apply` is true; with apply, paid_cents is corrected through
// the booking module and the change is audit-logged.
import { correctPaidCents } from '../booking/index.js';

const num = (v) => Number(v ?? 0);

// `bookingIds` optionally limits the run (tests, or checking one booking by hand).
export async function reconcilePayments(pool, adapter, { apply = false, actor = { uid: 'reconcile-script', role: 'admin' }, bookingIds = null } = {}) {
  const { rows: bookings } = await pool.query(
    `SELECT DISTINCT b.id, b.ref, b.paid_cents FROM bookings b JOIN payments p ON p.booking_id = b.id WHERE ($1::uuid[] IS NULL OR b.id = ANY($1)) ORDER BY b.ref`,
    [bookingIds]
  );
  const report = { checked: bookings.length, mismatches: [], errors: [], applied: apply };
  for (const b of bookings) {
    const { rows: payments } = await pool.query(`SELECT provider, provider_ref, amount_cents, status FROM payments WHERE booking_id = $1`, [b.id]);
    let actual = 0;
    let unknown = false;
    for (const p of payments) {
      if (p.provider === 'manual') { if (p.status === 'succeeded') actual += p.amount_cents; continue; }
      try {
        const intent = await adapter.retrieveIntent(p.provider_ref);
        if (intent.status === 'succeeded') actual += num(intent.amount_received ?? intent.amount);
      } catch (err) {
        unknown = true;
        report.errors.push({ ref: b.ref, error: `could not retrieve ${p.provider_ref}: ${err.message}` });
      }
    }
    if (unknown || actual === b.paid_cents) continue;
    report.mismatches.push({ ref: b.ref, bookingId: b.id, recordedCents: b.paid_cents, providerCents: actual });
    if (apply) await correctPaidCents(pool, b.id, actual, actor);
  }
  return report;
}
