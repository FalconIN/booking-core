// The only module that does date/time arithmetic. Everything else asks this
// module for "now", for local<->UTC conversion, and for duration math — never
// constructs raw `Date` offsets or does its own DST reasoning.
//
// Storage convention: instants as timestamptz (UTC). Bookings additionally
// store local_date/local_start (venue-local wall-clock) so displays never
// have to re-derive "what did the customer actually pick" through a
// timezone that might be reinterpreted later.

import { DateTime } from 'luxon';

const ISO_LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_LOCAL_TIME = /^\d{2}:\d{2}$/;

// Creates a time service bound to one venue timezone, with an injectable
// clock so tests can fast-forward (hold expiry, reminders, refund windows)
// without sleeping. `nowFn` must return a Luxon DateTime in UTC.
export function createTimeService(timezone, { nowFn } = {}) {
  if (!timezone || typeof timezone !== 'string') {
    throw new TypeError('createTimeService requires a venue timezone string');
  }
  // Fail fast on an invalid IANA zone rather than silently falling back to UTC.
  if (!DateTime.local().setZone(timezone).isValid) {
    throw new TypeError(`createTimeService: invalid timezone "${timezone}"`);
  }

  let clock = nowFn ?? (() => DateTime.utc());

  function now() {
    const dt = clock();
    if (!(dt instanceof DateTime) || !dt.isValid) {
      throw new TypeError('clock() must return a valid Luxon DateTime');
    }
    return dt.toUTC();
  }

  function nowLocal() {
    return now().setZone(timezone);
  }

  // Test-only override. Never called from production code paths.
  function setClock(fn) {
    clock = fn;
  }

  function assertLocalDate(localDate) {
    if (!ISO_LOCAL_DATE.test(localDate)) {
      throw new TypeError(`expected local date as YYYY-MM-DD, got ${String(localDate)}`);
    }
  }

  function assertLocalTime(localTime) {
    if (!ISO_LOCAL_TIME.test(localTime)) {
      throw new TypeError(`expected local time as HH:mm, got ${String(localTime)}`);
    }
  }

  // Combines a venue-local date and time into an instant (UTC), correctly
  // across DST transitions (Luxon resolves the wall-clock time in the given
  // zone, including the one hour that doesn't exist / exists twice a year).
  function localToUTC(localDate, localTime) {
    assertLocalDate(localDate);
    assertLocalTime(localTime);
    const dt = DateTime.fromISO(`${localDate}T${localTime}`, { zone: timezone });
    if (!dt.isValid) {
      throw new TypeError(`invalid local date/time: ${localDate} ${localTime} (${dt.invalidReason})`);
    }
    return dt.toUTC();
  }

  // Splits a UTC instant back into the venue-local date and time strings.
  function utcToLocal(utcDateTime) {
    const dt = toLuxonUTC(utcDateTime).setZone(timezone);
    return { localDate: dt.toFormat('yyyy-MM-dd'), localTime: dt.toFormat('HH:mm') };
  }

  function addMinutes(utcDateTime, minutes) {
    return toLuxonUTC(utcDateTime).plus({ minutes }).toUTC();
  }

  function diffMinutes(laterUtc, earlierUtc) {
    return toLuxonUTC(laterUtc).diff(toLuxonUTC(earlierUtc), 'minutes').minutes;
  }

  function isBefore(a, b) {
    return toLuxonUTC(a) < toLuxonUTC(b);
  }

  function isAfter(a, b) {
    return toLuxonUTC(a) > toLuxonUTC(b);
  }

  // Day-of-week in the venue's local calendar, as a lowercase 3-letter key
  // matching venue.json availability.days ("mon".."sun"), independent of
  // which UTC day the instant happens to fall on.
  function localWeekday(localDate) {
    assertLocalDate(localDate);
    const dt = DateTime.fromISO(localDate, { zone: timezone });
    const names = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    return names[dt.weekday - 1];
  }

  function toISO(utcDateTime) {
    return toLuxonUTC(utcDateTime).toISO();
  }

  function formatLocal(utcDateTime, fmt = 'd LLL yyyy, h:mm a') {
    return toLuxonUTC(utcDateTime).setZone(timezone).toFormat(fmt);
  }

  return {
    timezone,
    now,
    nowLocal,
    setClock,
    localToUTC,
    utcToLocal,
    addMinutes,
    diffMinutes,
    isBefore,
    isAfter,
    localWeekday,
    toISO,
    formatLocal,
  };
}

function toLuxonUTC(value) {
  if (value instanceof DateTime) return value.toUTC();
  if (value instanceof Date) return DateTime.fromJSDate(value, { zone: 'utc' });
  if (typeof value === 'string') {
    const dt = DateTime.fromISO(value, { zone: 'utc' });
    if (dt.isValid) return dt;
  }
  throw new TypeError(`cannot interpret as a UTC instant: ${String(value)}`);
}
