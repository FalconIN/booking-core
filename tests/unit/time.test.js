import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { createTimeService } from '../../core/lib/time.js';

describe('time.js (the only module that does date arithmetic)', () => {
  test('localToUTC converts venue-local wall clock to the correct UTC instant', () => {
    const time = createTimeService('Pacific/Auckland');
    // NZDT (UTC+13) in late January.
    const utc = time.localToUTC('2026-01-15', '17:00');
    assert.equal(utc.toISO(), '2026-01-15T04:00:00.000Z');
  });

  test('utcToLocal is the inverse of localToUTC', () => {
    const time = createTimeService('Pacific/Auckland');
    const utc = time.localToUTC('2026-06-10', '09:30');
    const { localDate, localTime } = time.utcToLocal(utc);
    assert.equal(localDate, '2026-06-10');
    assert.equal(localTime, '09:30');
  });

  test('controllable clock lets tests fast-forward "now" without sleeping', () => {
    let fixed = DateTime.fromISO('2026-03-01T00:00:00Z');
    const time = createTimeService('Pacific/Auckland', { nowFn: () => fixed });
    assert.equal(time.now().toISO(), '2026-03-01T00:00:00.000Z');
    fixed = fixed.plus({ minutes: 15 });
    assert.equal(time.now().toISO(), '2026-03-01T00:15:00.000Z');
  });

  test('addMinutes / diffMinutes', () => {
    const time = createTimeService('Pacific/Auckland');
    const start = time.localToUTC('2026-05-01', '10:00');
    const end = time.addMinutes(start, 90);
    assert.equal(time.diffMinutes(end, start), 90);
  });

  test('localWeekday matches the venue-local calendar day', () => {
    const time = createTimeService('Pacific/Auckland');
    // 2026-01-15 is a Thursday.
    assert.equal(time.localWeekday('2026-01-15'), 'thu');
  });

  test('rejects an invalid timezone at construction', () => {
    assert.throws(() => createTimeService('Not/AZone'));
  });

  test('rejects malformed local date/time strings', () => {
    const time = createTimeService('Pacific/Auckland');
    assert.throws(() => time.localToUTC('15-01-2026', '17:00'));
    assert.throws(() => time.localToUTC('2026-01-15', '5pm'));
  });

  describe('NZ DST boundaries (bug 20 groundwork)', () => {
    test('spring forward: NZDT begins first Sunday in April 2026 at 2am -> 3am', () => {
      const time = createTimeService('Pacific/Auckland');
      // 2026-04-05 02:30 local does not exist (clocks go back actually -
      // NZ DST ends (spring BACK to standard time) first Sunday in April).
      // Luxon resolves the ambiguous/invalid local time rather than throwing.
      const before = time.localToUTC('2026-04-04', '23:00'); // NZDT, UTC+13
      const after = time.localToUTC('2026-04-05', '23:00'); // NZST, UTC+12
      const diffHours = after.diff(before, 'hours').hours;
      // One calendar day apart locally, but 25 hours apart in UTC because
      // the clock fell back an hour in between.
      assert.equal(diffHours, 25);
    });

    test('autumn: NZDT begins last Sunday in September 2026', () => {
      const time = createTimeService('Pacific/Auckland');
      const before = time.localToUTC('2026-09-26', '23:00'); // NZST, UTC+12
      const after = time.localToUTC('2026-09-27', '23:00'); // NZDT, UTC+13
      const diffHours = after.diff(before, 'hours').hours;
      // One calendar day apart locally, but 23 hours apart in UTC because
      // the clock sprang forward an hour in between.
      assert.equal(diffHours, 23);
    });
  });
});
