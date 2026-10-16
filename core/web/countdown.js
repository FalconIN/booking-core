// The ONE countdown (bug 7). Every screen with a hold uses this module and
// feeds it the same two server values: expires_at and server_now. Clock skew
// between the server and this device is measured once, from server_now, and
// subtracted — a phone whose clock is five minutes off still shows the
// server's time remaining. Pure helpers are exported for tests.

// offset = serverTime - deviceTime at the moment the response arrived.
export function clockOffsetMs(serverNowIso, deviceNowMs) {
  return Date.parse(serverNowIso) - deviceNowMs;
}

export function remainingMs(expiresAtIso, offsetMs, deviceNowMs) {
  return Math.max(0, Date.parse(expiresAtIso) - (deviceNowMs + offsetMs));
}

export function formatRemaining(ms) {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Screen-reader announcements: at 5 minutes, 1 minute and expiry only, never
// every second (BUILD.md 11).
export const ANNOUNCE_AT_MS = [300_000, 60_000];

// opts: { expiresAt, serverNow, now?, onTick(ms, text, { calm }), onAnnounce(text), onExpire(),
//         calmUntilMs? (default 120000: calm until the last 2 minutes) }
export function createCountdown({ expiresAt, serverNow, now = () => Date.now(), onTick, onAnnounce, onExpire, calmUntilMs = 120_000, setTimer = setInterval, clearTimer = clearInterval }) {
  const offset = clockOffsetMs(serverNow, now());
  const announced = new Set();
  let done = false;
  let timer = null;

  function tick() {
    const ms = remainingMs(expiresAt, offset, now());
    onTick?.(ms, formatRemaining(ms), { calm: ms > calmUntilMs });
    for (const mark of ANNOUNCE_AT_MS) {
      if (ms <= mark && !announced.has(mark) && ms > 0) {
        announced.add(mark);
        onAnnounce?.(`${Math.ceil(mark / 60_000)} minute${mark > 60_000 ? 's' : ''} left to complete your booking`);
      }
    }
    if (ms <= 0 && !done) {
      done = true;
      stop();
      onAnnounce?.('Your hold has expired');
      onExpire?.();
    }
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  tick();
  if (!done) timer = setTimer(tick, 1000);
  return { stop, tick, get offsetMs() { return offset; } };
}
