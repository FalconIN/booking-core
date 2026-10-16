// Staff note on a booking (BUILD.md 8.6 "add note"). Appends to bookings.notes
// and writes an audit_log row with before/after.
import { writeAudit } from '../../lib/audit.js';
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
    await writeAudit(client, { actorId: actor.uid, actorRole: actor.role, action: 'booking_note_added', entity: 'bookings', entityId: bookingId, before: { notes: before }, after: { notes: after } });
    await client.query('COMMIT');
    return { notes: after };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
