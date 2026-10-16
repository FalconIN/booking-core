// Bug 6: session rate limiting locked out real customers mid-booking.
// Required behaviour: rate limiting counts new holds only. An identical
// active hold is resumed, not rejected, and never touches the rate limit
// bucket — only a genuinely new hold attempt does.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../../core/lib/db.js';
import { requestHold } from '../../core/modules/booking/index.js';
import { buildCtx, newCustomerActor, cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
const createdBookingIds = [];

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await cleanupBookings(migratePool, createdBookingIds);
  await pool.end();
  await migratePool.end();
});

describe('session-rate-limit-resumes-not-rejects', () => {
  test('repeated requests for the identical in-flight hold are resumed, even with a rate limit of 1', async () => {
    const { ctx } = buildCtx({ slotACapacity: 5 });
    const actor = newCustomerActor('resume');
    const tightLimit = { windowSec: 3600, limit: 1 }; // wide window: avoids flaking if the test crosses a real wall-clock window boundary
    const input = { source: 'web', packageKey: 'simple_pkg', localDate: '2026-11-30', localStart: '09:00', guests: { adults: 1, children: 0 } };

    // Idempotency-Keys are suffixed with the actor's own (random, per-run)
    // uid so a stale row left in idempotency_keys by an earlier test run
    // can never be replayed here — each run genuinely re-exercises resume,
    // rather than returning an old cached response.
    const first = await requestHold(pool, ctx, { ...input, idempotencyKey: `key-1-${actor.uid}` }, actor, { rateLimitTiers: tightLimit });
    createdBookingIds.push(first.booking.id);

    // Five more "retries" of the same selection, each a distinct Idempotency-Key
    // (simulating separate page loads/network retries), all with the rate
    // limit already exhausted by the first call. Every one must resume.
    for (let i = 0; i < 5; i++) {
      const resumed = await requestHold(pool, ctx, { ...input, idempotencyKey: `key-retry-${i}-${actor.uid}` }, actor, { rateLimitTiers: tightLimit });
      assert.equal(resumed.booking.id, first.booking.id, `retry ${i} should resume the same hold, not reject or create a new one`);
      assert.equal(resumed.resumed, true);
    }
  });

  test('a genuinely new hold attempt (different slot) still hits the rate limit once it is exhausted', async () => {
    const { ctx } = buildCtx({ slotACapacity: 5 });
    const actor = newCustomerActor('newslot');
    const tightLimit = { windowSec: 3600, limit: 1 }; // wide window: avoids flaking if the test crosses a real wall-clock window boundary

    const first = await requestHold(pool, ctx, {
      source: 'web', packageKey: 'simple_pkg', localDate: '2026-12-01', localStart: '09:00', guests: { adults: 1, children: 0 }, idempotencyKey: `first-slot-${actor.uid}`,
    }, actor, { rateLimitTiers: tightLimit });
    createdBookingIds.push(first.booking.id);

    await assert.rejects(
      requestHold(pool, ctx, {
        source: 'web', packageKey: 'simple_pkg', localDate: '2026-12-01', localStart: '10:00', guests: { adults: 1, children: 0 }, idempotencyKey: `second-slot-${actor.uid}`,
      }, actor, { rateLimitTiers: tightLimit }),
      (err) => err.code === 'RATE_LIMITED' && err.status === 429
    );
  });
});
