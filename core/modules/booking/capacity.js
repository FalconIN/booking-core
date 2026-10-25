// Capacity resolution and checking (BUILD.md 8.2 step 3). Two halves:
// - resolveConsumption: pure, expands a package's `consumes` declarations
//   (handling "*" and "all"/"per_guest"/fixed-number per BUILD.md section 7)
//   into concrete per-resource requirements for one booking.
// - assertCapacityAvailable: queries booking_consumption + blocks for
//   overlap (time-range overlap, including buffers, via the `range` the
//   caller already widened) and throws SLOT_UNAVAILABLE if the requirement
//   can't be satisfied. Must run inside the caller's transaction, after the
//   advisory locks and lazy hold expiry (core/modules/booking/holds.js) —
//   it does not take locks itself.
//
// Exclusivity rule (mirrors the DB's EXCLUDE constraint, which only stops
// two *exclusive* rows overlapping — this is the other half of that logic):
//   - any overlapping row that is itself exclusive blocks everything, full stop.
//   - a request for exclusive use is blocked by ANY overlap, exclusive or not.
//   - otherwise, overlapping non-exclusive units are summed and must leave
//     room for this request under the resource's capacity.

import { conflict } from '../../lib/errors.js';

export function resolveConsumption(config, pkg, guestsTotal) {
  const requirements = [];
  for (const c of pkg.consumes) {
    const targets = c.resource === '*' ? config.resources : config.resources.filter((r) => r.key === c.resource);
    for (const resource of targets) {
      const units = c.units === 'all' ? resource.capacity : c.units === 'per_guest' ? guestsTotal : c.units;
      requirements.push({
        resourceKey: resource.key,
        units,
        capacity: resource.capacity,
        exclusive: resource.exclusive || c.units === 'all',
      });
    }
  }
  return requirements;
}

// Widens [startsAt, endsAt) by the package's buffers for consumption
// purposes. The booking's own starts_at/ends_at (what the customer sees and
// what's displayed) are never widened — only the range used to check and
// record resource overlap is.
export function bufferedRange(startsAtUtc, endsAtUtc, bufferBeforeMin, bufferAfterMin, time) {
  return {
    from: time.addMinutes(startsAtUtc, -bufferBeforeMin),
    to: time.addMinutes(endsAtUtc, bufferAfterMin),
  };
}

// Throws SLOT_UNAVAILABLE when the slot cannot be had. On success it also
// RETURNS how much room is left — the smallest headroom across the resources
// this booking needs, or null when the booking takes a resource exclusively
// and "how many more" is not a meaningful question. The number is already
// computed here to make the decision, so handing it back lets a slot picker
// say "3 left" without running every one of these queries a second time.
// Callers that only care whether it throws can keep ignoring the return.
export async function assertCapacityAvailable(client, { requirements, range, excludeBookingId = null }) {
  let remaining = null;
  for (const req of requirements) {
    const blockRows = await client.query(
      `SELECT 1 FROM blocks
         WHERE (resource_key = $1 OR resource_key IS NULL)
           AND during && tstzrange($2::timestamptz, $3::timestamptz, '[)')
         LIMIT 1`,
      [req.resourceKey, range.from.toISO(), range.to.toISO()]
    );
    if (blockRows.rows.length > 0) {
      throw conflict('SLOT_UNAVAILABLE', `resource "${req.resourceKey}" is blocked for this time`);
    }

    const { rows } = await client.query(
      `SELECT units, exclusive FROM booking_consumption
         WHERE resource_key = $1 AND active
           AND during && tstzrange($2::timestamptz, $3::timestamptz, '[)')
           AND ($4::uuid IS NULL OR booking_id != $4)`,
      [req.resourceKey, range.from.toISO(), range.to.toISO(), excludeBookingId]
    );

    if (rows.some((r) => r.exclusive)) {
      throw conflict('SLOT_UNAVAILABLE', `resource "${req.resourceKey}" is exclusively booked for this time`);
    }
    if (req.exclusive && rows.length > 0) {
      throw conflict('SLOT_UNAVAILABLE', `resource "${req.resourceKey}" cannot be exclusively booked — already in use for this time`);
    }
    if (!req.exclusive) {
      const used = rows.reduce((sum, r) => sum + r.units, 0);
      if (used + req.units > req.capacity) {
        throw conflict('SLOT_UNAVAILABLE', `resource "${req.resourceKey}" would exceed capacity (${used} + ${req.units} > ${req.capacity})`);
      }
      // Room left AFTER this booking takes its share.
      const headroom = req.capacity - used - req.units;
      remaining = remaining === null ? headroom : Math.min(remaining, headroom);
    }
  }
  return { remaining };
}
