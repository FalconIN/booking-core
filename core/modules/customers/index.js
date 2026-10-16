// Customer profiles (BUILD.md section 4/8.4: "profiles" belongs to this
// module — booking must call through here rather than writing the
// customers table itself, per "modules own their tables").
//
// Privacy tools (export, correction, anonymise — BUILD.md 8.4) are deferred:
// they're exposed as admin actions (section 8.6 "Customers: ... export,
// anonymise"), so they're built alongside the admin module rather than
// stubbed empty here now (see DECISIONS.md).

import { newId } from '../../lib/ids.js';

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

// Admin/phone/walk-in bookings (BUILD.md 8.2 "Admin-created bookings"): no
// auth_uid exists to dedupe on, so this always creates a fresh profile.
// Picking an existing customer by search is an admin-UI concern (8.6),
// out of scope here — the admin route passes `customerId` instead when the
// customer already has a profile.
export async function createWalkInCustomer(pool, { email = null, phone = null, name = null }) {
  const { rows } = await pool.query(
    `INSERT INTO customers (id, auth_uid, email, phone_e164, name) VALUES ($1, NULL, $2, $3, $4) RETURNING *`,
    [newId(), email, phone, name]
  );
  return rows[0];
}

export async function getCustomerById(pool, id) {
  const { rows } = await pool.query('SELECT * FROM customers WHERE id = $1', [id]);
  return rows[0] ?? null;
}
