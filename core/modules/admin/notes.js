// Staff note on a booking (BUILD.md 8.6 "add note"). Appends to bookings.notes
// and writes an audit_log row with before/after.
import { newId } from '../../lib/ids.js';
import { notFound } from '../../lib/errors.js';

export async function addBookingNote(pool, bookingId, note, actor) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT id, notes FROM bookings WHERE id = $1 FOR UPDATE', [bookingId]);
    if (!rows[0]) throw notFound('booking not found');
    const before = rows[0].notes;
    const after = before ? `${before}\n[${actor.role}] ${note}` : `[${actor.role}] ${note}`;
    await client.query('UPDATE bookings SET notes = $1, updated_at = now(), version = version + 1 WHERE id = $2', [after, bookingId]);
    await client.query(
      `INSERT INTO audit_log (id, actor_id, actor_role, action, entity, entity_id, before, after) VALUES ($1, $2, $3, 'booking_note_added', 'bookings', $4, $5, $6)`,
      [newId(), actor.uid, actor.role, bookingId, JSON.stringify({ notes: before }), JSON.stringify({ notes: after })]
    );
    await client.query('COMMIT');
    return { notes: after };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
