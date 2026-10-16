// Fake notify adapter: local dev and tests only. One instance can stand in
// for either channel (BUILD.md 8.5: "all three share an interface") — it
// just logs/records instead of sending, and lets tests assert on exactly
// what would have gone out and simulate a failure for retry/backoff tests.

import { randomUUID } from 'node:crypto';

export function createFakeNotifyAdapter() {
  const calls = [];
  let failNext = 0;

  async function send({ channel, to, subject, body }) {
    calls.push({ channel, to, subject, body });
    if (failNext > 0) {
      failNext -= 1;
      throw new Error('fake adapter: simulated send failure');
    }
    return { providerMessageId: `fake_msg_${randomUUID()}`, status: 'sent' };
  }

  // Test-only: the next N send() calls throw instead of succeeding.
  function failNextSends(n = 1) {
    failNext = n;
  }

  return { kind: 'fake', send, calls, failNextSends };
}
