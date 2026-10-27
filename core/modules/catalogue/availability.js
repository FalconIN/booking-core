// Pure availability rules (BUILD.md 8.1), separately tested from price().
// "Pure" here means deterministic given its inputs — it never reads the
// system clock itself; callers pass a time service (core/lib/time.js),
// whose clock tests can fix, so results never depend on wall-clock time at
// the moment the test happens to run.

import { badRequest } from '../../lib/errors.js';

function minutesSinceMidnight(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

const shapeOf = (o) => ({ windows: o.windows, explicit_slots: o.explicit_slots, slot_interval_min: o.slot_interval_min });

// Resolves which availability shape applies to a given weekday: an
// override whose `days` includes it takes precedence over the base rule
// (BUILD.md 7: "per-day overrides, different slots on Friday/Saturday").
// Returns null if the package isn't offered at all on that weekday.
//
// `localDate` ('YYYY-MM-DD') is optional and only matters when a venue uses
// date-ranged (seasonal) overrides. Precedence, most specific first:
//   1. an override whose date range contains localDate (a season)
//   2. an override with no date range (a plain weekday rule)
//   3. the base rule
// so holiday hours win over term-time hours on the days they cover, and a
// season can open a weekday the base rule never offers.
function effectiveRuleForWeekday(availability, weekday, localDate = null) {
  const forThisDay = (availability.overrides ?? []).filter((o) => o.days.includes(weekday));
  if (localDate) {
    const seasonal = forThisDay.find((o) => o.from && o.to && localDate >= o.from && localDate <= o.to);
    if (seasonal) return shapeOf(seasonal);
  }
  const plain = forThisDay.find((o) => !o.from && !o.to);
  if (plain) return shapeOf(plain);
  if (availability.days.includes(weekday)) return shapeOf(availability);
  return null;
}

function isValidSlotStartForRule(rule, localStart, durationMin) {
  if (rule.explicit_slots?.includes(localStart)) return true;
  if (!rule.windows) return false;

  const startMin = minutesSinceMidnight(localStart);
  for (const window of rule.windows) {
    const windowFromMin = minutesSinceMidnight(window.from);
    const windowToMin = minutesSinceMidnight(window.to);
    if (startMin < windowFromMin || startMin + durationMin > windowToMin) continue;
    if (rule.slot_interval_min && (startMin - windowFromMin) % rule.slot_interval_min !== 0) continue;
    return true;
  }
  return false;
}

// Enumerates every valid local start time ("HH:mm") for a package on a
// given weekday, for building a calendar/slot picker. Does not apply
// lead-time or max-advance — those are about "when is now", not "what
// slots exist on this weekday in principle".
//
// `localDate` is optional and only needed when the venue has seasonal
// (date-ranged) overrides; without it they are ignored and the weekday rules
// apply, exactly as before seasons existed.
export function listSlotsForWeekday(config, packageKey, weekday, localDate = null) {
  const pkg = config.packages.find((p) => p.key === packageKey);
  if (!pkg) throw badRequest(`unknown package key "${packageKey}"`);
  const rule = effectiveRuleForWeekday(pkg.availability, weekday, localDate);
  if (!rule) return [];

  if (rule.explicit_slots) return [...rule.explicit_slots];

  const slots = [];
  for (const window of rule.windows ?? []) {
    const windowFromMin = minutesSinceMidnight(window.from);
    const windowToMin = minutesSinceMidnight(window.to);
    const step = rule.slot_interval_min;
    for (let startMin = windowFromMin; startMin + pkg.duration_min <= windowToMin; startMin += step) {
      const h = String(Math.floor(startMin / 60)).padStart(2, '0');
      const m = String(startMin % 60).padStart(2, '0');
      slots.push(`${h}:${m}`);
    }
  }
  return slots;
}

// The pure predicate itself. `time` is a core/lib/time.js service instance
// (its clock may be fixed by the caller/test).
export function isSlotOfferable({ config, packageKey, localDate, localStart, time }) {
  const pkg = config.packages.find((p) => p.key === packageKey);
  if (!pkg) throw badRequest(`unknown package key "${packageKey}"`);

  // A package the venue has switched off is never offered or bookable. This is
  // the single enforcement point: listAvailability filters on it and
  // createBooking's offer check (web/admin) rejects on it; import skips that
  // check, so historical rows for a now-off package still import.
  if (pkg.available === false) return false;

  const weekday = time.localWeekday(localDate);
  const rule = effectiveRuleForWeekday(pkg.availability, weekday, localDate);
  if (!rule) return false;

  if (!isValidSlotStartForRule(rule, localStart, pkg.duration_min)) return false;

  const slotStartUtc = time.localToUTC(localDate, localStart);
  const nowUtc = time.now();

  const leadMinutesOk = time.diffMinutes(slotStartUtc, nowUtc) >= pkg.availability.lead_time_hours * 60;
  if (!leadMinutesOk) return false;

  const nowLocalDate = time.utcToLocal(nowUtc).localDate;
  const daysAhead = Math.round(
    (new Date(`${localDate}T00:00:00Z`).getTime() - new Date(`${nowLocalDate}T00:00:00Z`).getTime()) / 86_400_000
  );
  if (daysAhead > pkg.availability.max_advance_days) return false;

  return true;
}
