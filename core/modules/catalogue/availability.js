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

// Resolves which availability shape applies to a given weekday: an
// override whose `days` includes it takes precedence over the base rule
// (BUILD.md 7: "per-day overrides, different slots on Friday/Saturday").
// Returns null if the package isn't offered at all on that weekday.
function effectiveRuleForWeekday(availability, weekday) {
  const override = availability.overrides?.find((o) => o.days.includes(weekday));
  if (override) {
    return {
      windows: override.windows,
      explicit_slots: override.explicit_slots,
      slot_interval_min: override.slot_interval_min,
    };
  }
  if (availability.days.includes(weekday)) {
    return {
      windows: availability.windows,
      explicit_slots: availability.explicit_slots,
      slot_interval_min: availability.slot_interval_min,
    };
  }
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
export function listSlotsForWeekday(config, packageKey, weekday) {
  const pkg = config.packages.find((p) => p.key === packageKey);
  if (!pkg) throw badRequest(`unknown package key "${packageKey}"`);
  const rule = effectiveRuleForWeekday(pkg.availability, weekday);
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

  const weekday = time.localWeekday(localDate);
  const rule = effectiveRuleForWeekday(pkg.availability, weekday);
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
