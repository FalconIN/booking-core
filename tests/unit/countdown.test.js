import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createCountdown, remainingMs, clockOffsetMs, formatRemaining } from '../../core/web/countdown.js';

const noTimer = { setTimer: () => 1, clearTimer: () => {} };

describe('countdown module (bug 7: one timer, skew-corrected)', () => {
  test('timer-single-source: a device clock 5 minutes fast shows the same remaining time as an accurate one', () => {
    const serverNow = '2027-01-01T00:00:00.000Z';
    const expiresAt = '2027-01-01T00:15:00.000Z';
    const accurate = remainingMs(expiresAt, clockOffsetMs(serverNow, Date.parse(serverNow)), Date.parse(serverNow));
    const fastDevice = Date.parse(serverNow) + 5 * 60_000;
    const skewed = remainingMs(expiresAt, clockOffsetMs(serverNow, fastDevice), fastDevice);
    assert.equal(accurate, 15 * 60_000);
    assert.equal(skewed, accurate);
  });

  test('two countdowns fed the same server values agree at every tick, on different skews', () => {
    const serverNow = '2027-01-01T00:00:00.000Z';
    const expiresAt = '2027-01-01T00:10:00.000Z';
    let tA = Date.parse(serverNow) - 90_000; // device A: 90s slow
    let tB = Date.parse(serverNow) + 400_000; // device B: 400s fast
    const seen = { A: [], B: [] };
    const a = createCountdown({ expiresAt, serverNow, now: () => tA, onTick: (ms) => seen.A.push(ms), ...noTimer });
    const b = createCountdown({ expiresAt, serverNow, now: () => tB, onTick: (ms) => seen.B.push(ms), ...noTimer });
    for (let i = 0; i < 5; i += 1) { tA += 60_000; tB += 60_000; a.tick(); b.tick(); }
    assert.deepEqual(seen.A, seen.B);
    assert.equal(seen.A[0], 600_000);
  });

  test('announces at 5 min, 1 min and expiry only (not every second), and fires onExpire once', () => {
    const serverNow = '2027-01-01T00:00:00.000Z';
    let t = Date.parse(serverNow);
    const said = [];
    let expired = 0;
    const c = createCountdown({ expiresAt: '2027-01-01T00:06:00.000Z', serverNow, now: () => t, onAnnounce: (m) => said.push(m), onExpire: () => { expired += 1; }, ...noTimer });
    for (let i = 0; i < 400; i += 1) { t += 1000; c.tick(); }
    assert.equal(said.length, 3);
    assert.match(said[0], /5 minutes/);
    assert.match(said[1], /1 minute/);
    assert.match(said[2], /expired/);
    assert.equal(expired, 1);
  });

  test('calm until the last 2 minutes', () => {
    const serverNow = '2027-01-01T00:00:00.000Z';
    let t = Date.parse(serverNow);
    const calm = [];
    const c = createCountdown({ expiresAt: '2027-01-01T00:03:00.000Z', serverNow, now: () => t, onTick: (ms, _text, o) => calm.push(o.calm), ...noTimer });
    t += 30_000; c.tick();
    t += 60_000; c.tick();
    assert.deepEqual(calm, [true, true, false]);
    assert.equal(formatRemaining(61_000), '1:01');
  });
});
