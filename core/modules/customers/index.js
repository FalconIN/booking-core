// Customer profiles (BUILD.md section 4/8.4: "profiles" belongs to this
// module — booking must call through here rather than writing the
// customers table itself, per "modules own their tables").
//
// Privacy tools (export, correction, anonymise — BUILD.md 8.4, NZ Privacy
// Act 2020 mindset) are built now, alongside the admin module that exposes
// them (section 8.6 "Customers: ... export, anonymise") — see DECISIONS.md D3.11.

import { newId } from '../../lib/ids.js';
import { notFound, badRequest } from '../../lib/errors.js';
import { writeAudit } from '../../lib/audit.js';

// Web bookings resolve the customer from the verified auth token. Race-safe
// across two concurrent first-time requests from the same new customer via
// ON CONFLICT — the INSERT either creates the row or no-ops onto the
// existing one, and RETURNING always gives back the canonical row either way.
export async function findOrCreateCustomerByAuthUid(pool, { authUid, email = null, phone = null, name = null }) {
  if (!authUid) throw new TypeError('findOrCreateCustomerByAuthUid requires authUid');
  const { rows } = await pool.query(
    `INSERT INTO customers (id, auth_uid, email, phone_e164, name)
       VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (auth_uid) DO UPDATE SET auth_uid = EXCLUDED.auth_uid
     RETURNING *`,
    [newId(), authUid, email, phone, name]
  );
  return rows[0];
}

// Details the customer typed in the booking flow (name, phone, email). Phone is
// normalised to E.164 and rejected if invalid (BUILD.md 8.4); blanks never
// overwrite what we already hold.
export async function updateOwnProfile(pool, id, { name = null, phone = null, email = null }) {
  const { rows } = await pool.query(
    `UPDATE customers SET name = COALESCE($2, name), phone_e164 = COALESCE($3, phone_e164), email = COALESCE($4, email) WHERE id = $1 RETURNING *`,
    [id, name || null, phone ? normalisePhone(phone) : null, email || null]
  );
  return rows[0];
}

// Admin/phone/walk-in bookings (BUILD.md 8.2 "Admin-created bookings"): no
// auth_uid exists to dedupe on, so this always creates a fresh profile.
// Picking an existing customer by search is an admin-UI concern (8.6),
// out of scope here — the admin route passes `customerId` instead when the
// customer already has a profile.
// E.164 normalisation, NZ default (+64) — BUILD.md 8.4. Rejects anything that
// can't be a valid number at the boundary.
export function normalisePhone(raw) {
  const compact = String(raw).replace(/[\s().-]/g, '');
  let e164;
  if (/^\+\d+$/.test(compact)) e164 = compact;
  else if (/^00\d+$/.test(compact)) e164 = `+${compact.slice(2)}`;
  else if (/^0\d+$/.test(compact)) e164 = `+64${compact.slice(1)}`;
  if (!e164 || !/^\+[1-9]\d{7,14}$/.test(e164)) throw badRequest('invalid phone number');
  return e164;
}

export async function createWalkInCustomer(pool, { email = null, phone = null, name = null }) {
  if (phone) phone = normalisePhone(phone);
  const { rows } = await pool.query(
    `INSERT INTO customers (id, auth_uid, email, phone_e164, name) VALUES ($1, NULL, $2, $3, $4) RETURNING *`,
    [newId(), email, phone, name]
  );
  return rows[0];
}

export async function findCustomerByEmail(pool, email) {
  const { rows } = await pool.query('SELECT * FROM customers WHERE lower(email) = lower($1) AND anonymised_at IS NULL ORDER BY created_at LIMIT 1', [email]);
  return rows[0] ?? null;
}

export async function findCustomerByAuthUid(pool, authUid) {
  const { rows } = await pool.query('SELECT * FROM customers WHERE auth_uid = $1', [authUid]);
  return rows[0] ?? null;
}

export async function getCustomerById(pool, id) {
  const { rows } = await pool.query('SELECT * FROM customers WHERE id = $1', [id]);
  return rows[0] ?? null;
}

// Admin list/search (BUILD.md 8.6: "Customers: list, search ..."). Search
// matches name, email or phone — the same three fields the admin bookings
// table searches a booking's owner by.
export async function listCustomers(pool, { search = null, limit = 50, offset = 0 } = {}) {
  if (search) {
    const { rows } = await pool.query(
      `SELECT * FROM customers WHERE anonymised_at IS NULL
         AND (name ILIKE $1 OR email ILIKE $1 OR phone_e164 ILIKE $1)
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [`%${search}%`, limit, offset]
    );
    return rows;
  }
  const { rows } = await pool.query('SELECT * FROM customers WHERE anonymised_at IS NULL ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset]);
  return rows;
}

// Detail + booking history (BUILD.md 8.6: "... detail, history, export, anonymise").
export async function getCustomerDetail(pool, id) {
  const customer = await getCustomerById(pool, id);
  if (!customer) throw notFound('customer not found');
  const { rows: bookings } = await pool.query(
    'SELECT id, ref, package_key, state, payment_status, local_date, local_start, total_cents FROM bookings WHERE customer_id = $1 ORDER BY local_date DESC, local_start DESC',
    [id]
  );
  return { customer, bookings };
}

// Export everything held for a customer (NZ Privacy Act 2020 mindset:
// "admin can export everything held for a customer as JSON" — BUILD.md 8.4).
export async function exportCustomerData(pool, id) {
  const customer = await getCustomerById(pool, id);
  if (!customer) throw notFound('customer not found');
  const { rows: bookings } = await pool.query('SELECT * FROM bookings WHERE customer_id = $1 ORDER BY created_at', [id]);
  const bookingIds = bookings.map((b) => b.id);
  const { rows: payments } = bookingIds.length
    ? await pool.query('SELECT * FROM payments WHERE booking_id = ANY($1) ORDER BY created_at', [bookingIds])
    : { rows: [] };
  return { customer, bookings, payments };
}

// Anonymise: replace personal fields, keep financial records and booking
// history without identity (BUILD.md 8.4). Audit-logged. Idempotent — a
// second call on an already-anonymised customer is a safe no-op.
export async function anonymiseCustomer(pool, id, actor) {
  const customer = await getCustomerById(pool, id);
  if (!customer) throw notFound('customer not found');
  if (customer.anonymised_at) return customer;

  const { rows } = await pool.query(
    `UPDATE customers SET name = NULL, email = NULL, phone_e164 = NULL, auth_uid = NULL, anonymised_at = now() WHERE id = $1 RETURNING *`,
    [id]
  );
  await writeAudit(pool, { actorId: actor.uid, actorRole: actor.role, action: 'customer_anonymised', entity: 'customers', entityId: id, before: customer, after: rows[0] });
  return rows[0];
}

// Admin correction of a customer's details (BUILD.md 8.4). Audit-logged with
// before/after. Anonymised customers can't be edited back into identity.
export async function correctCustomer(pool, id, { name, email, phone }, actor) {
  const customer = await getCustomerById(pool, id);
  if (!customer) throw notFound('customer not found');
  if (customer.anonymised_at) throw badRequest('customer is anonymised');
  const { rows } = await pool.query(
    `UPDATE customers SET name = COALESCE($2, name), email = COALESCE($3, email), phone_e164 = COALESCE($4, phone_e164) WHERE id = $1 RETURNING *`,
    [id, name ?? null, email ?? null, phone ? normalisePhone(phone) : null]
  );
  await writeAudit(pool, { actorId: actor.uid, actorRole: actor.role, action: 'customer_corrected', entity: 'customers', entityId: id, before: customer, after: rows[0] });
  return rows[0];
}
