// CSV import (BUILD.md 8.8). Every booking goes through createBooking() with
// source 'import', so it consumes capacity and cannot double-book; conflicts
// are reported, never forced. Historical payments are manual rows flagged
// method = 'imported' with no Stripe call and no notification. Idempotent on
// the external reference column. Dry-run is the default: it validates, prices
// and checks capacity against what is already in the database, but writes
// nothing. (Two rows in the same file that clash with each other are only
// detected on --apply, since a dry run has not written the first one.)
import { z } from 'zod';
import { createBooking, finalizeImportedBooking } from '../booking/index.js';
import { recordImportedPayment } from '../payments/index.js';
import { findCustomerByEmail } from '../customers/index.js';
import { getPackage, price } from '../catalogue/index.js';
import { resolveConsumption, bufferedRange, assertCapacityAvailable } from '../booking/capacity.js';
import { parseCsv } from './csv.js';

export const MappingSchema = z.object({
  columns: z.object({
    externalRef: z.string().min(1),
    packageKey: z.string().min(1),
    localDate: z.string().min(1),
    localStart: z.string().min(1),
    adults: z.string().min(1),
    children: z.string().optional(),
    name: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().optional(),
    notes: z.string().optional(),
    paid: z.string().optional(),
    status: z.string().optional(),
  }).strict(),
  packageMap: z.record(z.string()).default({}),
  statusMap: z.record(z.enum(['confirmed', 'completed', 'skip'])).default({}),
  dateFormat: z.enum(['YYYY-MM-DD', 'DD/MM/YYYY']).default('YYYY-MM-DD'),
  moneyUnit: z.enum(['dollars', 'cents']).default('dollars'),
}).strict();

function parseDate(raw, format) {
  const m = format === 'DD/MM/YYYY' ? /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw) : /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const [y, mo, d] = format === 'DD/MM/YYYY' ? [m[3], m[2], m[1]] : [m[1], m[2], m[3]];
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso ? null : iso;
}

function parseTime(raw) {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(raw);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function parseCents(raw, unit) {
  if (raw === '' || raw == null) return 0;
  const n = Number(String(raw).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return unit === 'cents' ? Math.round(n) : Math.round(n * 100);
}

// Pure per-row validation. Returns { ok: true, value } or { ok: false, errors: [] }.
export function validateRow(row, mapping, config) {
  const c = mapping.columns;
  const errors = [];
  const get = (col) => (col ? row[col] ?? '' : '');
  const externalRef = get(c.externalRef);
  if (!externalRef) errors.push(`missing ${c.externalRef}`);
  const rawPkg = get(c.packageKey);
  const packageKey = mapping.packageMap[rawPkg] ?? rawPkg;
  if (!getPackage(config, packageKey)) errors.push(`unknown package "${rawPkg}" (add it to packageMap)`);
  const localDate = parseDate(get(c.localDate), mapping.dateFormat);
  if (!localDate) errors.push(`invalid date "${get(c.localDate)}" (expected ${mapping.dateFormat})`);
  const localStart = parseTime(get(c.localStart));
  if (!localStart) errors.push(`invalid time "${get(c.localStart)}"`);
  const adults = Number(get(c.adults));
  if (!Number.isInteger(adults) || adults < 0) errors.push(`invalid adults "${get(c.adults)}"`);
  const children = get(c.children) === '' ? 0 : Number(get(c.children));
  if (!Number.isInteger(children) || children < 0) errors.push(`invalid children "${get(c.children)}"`);
  const paidCents = parseCents(get(c.paid), mapping.moneyUnit);
  if (paidCents === null) errors.push(`invalid paid amount "${get(c.paid)}"`);
  const rawStatus = get(c.status);
  const status = rawStatus ? mapping.statusMap[rawStatus] ?? 'confirmed' : 'confirmed';
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      externalRef, packageKey, localDate, localStart, guests: { adults, children }, status, paidCents,
      notes: get(c.notes) || undefined,
      customer: { name: get(c.name) || null, email: get(c.email) || null, phone: get(c.phone) || null },
    },
  };
}

async function capacityConflict(pool, ctx, v) {
  const { config, time } = ctx;
  const pkg = getPackage(config, v.packageKey);
  const priced = price(config, { packageKey: v.packageKey, guests: v.guests });
  const startsAt = time.localToUTC(v.localDate, v.localStart);
  const range = bufferedRange(startsAt, time.addMinutes(startsAt, pkg.duration_min), pkg.buffer_before_min, pkg.buffer_after_min, time);
  const client = await pool.connect();
  try {
    await assertCapacityAvailable(client, { requirements: resolveConsumption(config, pkg, priced.guests.total), range });
    return null;
  } catch (err) {
    if (err.code === 'SLOT_UNAVAILABLE') return err.message;
    throw err;
  } finally {
    client.release();
  }
}

// Returns { applied, created: [{ row, externalRef, ref }], skipped: [{ row, externalRef, reason }], errors: [{ row, errors }] }.
// `row` numbers are CSV line numbers (the header is line 1).
export async function importBookings(pool, ctx, { csvText, mapping, apply = false, actor }) {
  const rows = parseCsv(csvText);
  const report = { applied: apply, created: [], skipped: [], errors: [] };
  const seenInFile = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    const rowNumber = i + 2;
    const checked = validateRow(rows[i], mapping, ctx.config);
    if (!checked.ok) { report.errors.push({ row: rowNumber, errors: checked.errors }); continue; }
    const v = checked.value;
    if (v.status === 'skip') { report.skipped.push({ row: rowNumber, externalRef: v.externalRef, reason: 'status mapped to skip' }); continue; }
    if (seenInFile.has(v.externalRef)) { report.skipped.push({ row: rowNumber, externalRef: v.externalRef, reason: 'duplicate external reference within the file' }); continue; }
    seenInFile.add(v.externalRef);
    const { rows: existing } = await pool.query("SELECT ref FROM bookings WHERE source = 'import' AND external_ref = $1", [v.externalRef]);
    if (existing[0]) { report.skipped.push({ row: rowNumber, externalRef: v.externalRef, reason: `already imported as ${existing[0].ref}` }); continue; }

    const conflict = await capacityConflict(pool, ctx, v);
    if (conflict) { report.errors.push({ row: rowNumber, errors: [`capacity conflict: ${conflict}`] }); continue; }
    if (!apply) { report.created.push({ row: rowNumber, externalRef: v.externalRef, ref: null }); continue; }

    try {
      const existingCustomer = v.customer.email ? await findCustomerByEmail(pool, v.customer.email) : null;
      const input = { source: 'import', externalRef: v.externalRef, packageKey: v.packageKey, localDate: v.localDate, localStart: v.localStart, guests: v.guests, notes: v.notes, noExpiry: true };
      if (existingCustomer) input.customerId = existingCustomer.id;
      else input.customer = v.customer;
      const { booking } = await createBooking(pool, ctx, input, actor);
      if (v.paidCents > 0) await recordImportedPayment(pool, { bookingId: booking.id, amountCents: v.paidCents });
      await finalizeImportedBooking(pool, booking.id, { completed: v.status === 'completed' });
      report.created.push({ row: rowNumber, externalRef: v.externalRef, ref: booking.ref });
    } catch (err) {
      report.errors.push({ row: rowNumber, errors: [err.message] });
    }
  }
  return report;
}
