// BUILD.md 8.5: "Business events insert outbox rows with a dedupe_key ...
// A duplicate key is silently ignored, so no duplicate SMS or email ever
// sends." Exercised directly at the enqueue()/outbox level (independent of
// which higher-level event triggered it).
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

describe('outbox-dedupe-no-duplicate-sends', () => {
  test('inserting the same dedupe_key twice produces exactly one outbox row, and sendDue only ever sends it once', async () => {
    const dedupeKey = `test:outbox-dedupe:${Date.now()}`;
    const payload = { to: '+64210000001', body: 'one and only one send' };

    const first = await enqueue(pool, { dedupeKey, channel: 'sms', template: 'booking_confirmed', payload });
    const second = await enqueue(pool, { dedupeKey, channel: 'sms', template: 'booking_confirmed', payload });
    assert.equal(first.enqueued, true);
    assert.equal(second.enqueued, false, 'the duplicate insert must be silently ignored');

    const { rows: before } = await pool.query('SELECT count(*)::int AS n FROM notifications_outbox WHERE dedupe_key = $1', [dedupeKey]);
    assert.equal(before[0].n, 1);

    // dedupeKeyPrefix scopes sendDue's claim to this row only — otherwise
    // its claim query (by design, FOR UPDATE SKIP LOCKED over ALL due
    // rows) races with other test files' own pending rows in the same
    // shared notifications_outbox table.
    const adapter = createFakeNotifyAdapter();
    await sendDue(pool, { sms: adapter, email: adapter }, { limit: 50, dedupeKeyPrefix: dedupeKey });
    assert.equal(adapter.calls.filter((c) => c.body === 'one and only one send').length, 1);
  });
});
