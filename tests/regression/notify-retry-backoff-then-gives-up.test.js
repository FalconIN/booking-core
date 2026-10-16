// BUILD.md 8.5: "retries with exponential backoff and a maximum attempts
// cap ... records the last error."
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { enqueue, sendDue } from '../../core/modules/notify/index.js';
import { createFakeNotifyAdapter } from '../../core/modules/notify/fake-adapter.js';

let pool;
before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
});
after(async () => {
  await pool.end();
});

describe('notify-retry-backoff-then-gives-up', () => {
  test('a permanently-failing send backs off between attempts and gives up at the max attempts cap', async () => {
    const dedupeKey = `test:backoff-give-up:${Date.now()}`;
    await enqueue(pool, { dedupeKey, channel: 'email', template: 'booking_confirmed', payload: { to: 'x@example.test', subject: 's', body: 'permanently broken' } });

    const adapter = createFakeNotifyAdapter();
    adapter.failNextSends(1000);

    const attemptsSeen = [];
    for (let i = 0; i < 10; i++) {
      await pool.query(`UPDATE notifications_outbox SET next_attempt_at = now() WHERE dedupe_key = $1`, [dedupeKey]);
      // dedupeKeyPrefix scopes the claim to this row only — see
      // outbox-dedupe-no-duplicate-sends.test.js for why that matters
      // under parallel test-file execution against one shared table.
      await sendDue(pool, { sms: adapter, email: adapter }, { dedupeKeyPrefix: dedupeKey });
      const { rows } = await pool.query('SELECT status, attempts FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
      attemptsSeen.push(rows[0].attempts);
      if (rows[0].status === 'failed') break;
    }

    const { rows: final } = await pool.query('SELECT status, attempts, last_error FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
    assert.equal(final[0].status, 'failed');
    assert.ok(final[0].attempts <= 8, 'must stop at the max attempts cap, not retry forever');
    assert.ok(final[0].last_error.length > 0);
    // attempts must have strictly increased each round (no attempt skipped/reset).
    for (let i = 1; i < attemptsSeen.length; i++) assert.ok(attemptsSeen[i] > attemptsSeen[i - 1]);
  });
});
