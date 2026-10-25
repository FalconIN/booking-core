// core/web/flow.js + client.js driven end to end in Node (no DOM, no CSS) against
// the real v1 API, real Postgres and the fake payment processor. Proves the
// frontend is replaceable: everything a design needs is state + events.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { createClient, ApiError } from '../../core/web/client.js';
import { createBookingFlow, validateStep, normalisePhone as clientPhone, STEPS } from '../../core/web/flow.js';
import { normalisePhone as serverPhone } from '../../core/modules/customers/index.js';
import { encodeDevToken } from '../../core/modules/customers/auth/dev-adapter.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';
import { startAdminApp } from '../helpers/admin-app.js';

let pool;
let migratePool;
let app;
let baseUrl;
const emails = [];
const sfx = Date.now().toString(36);
const DAY = (n) => `2027-03-${String(n).padStart(2, '0')}`;
let dayCounter = 1;
const nextDay = () => DAY(dayCounter++); // each test books a different day so they never share capacity

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
  const room = `room_flow_${sfx}`;
  const config = validateVenueConfig({
    venue: { slug: 'flowtest', name: 'Flow Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: room, name: 'Room', kind: 'space', capacity: 1, exclusive: false }],
    packages: [{
      key: 'party', name: 'Party', pricing: { model: 'per_guest', per_guest_cents: 1000 }, guests: { min: 2, max: 12, children_input: 'stepper' }, duration_min: 60,
      buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: room, units: 1 }],
      availability: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], windows: [{ from: '09:00', to: '12:00' }], slot_interval_min: 60, lead_time_hours: 0, max_advance_days: 1000 },
      requires_food_choice: true, addons: ['pizza'],
    }],
    addons: [{ key: 'pizza', name: 'Pizza', unit_price_cents: 2000, charge_at: 'checkout', selection: 'split_across_variants', variants: [
      { key: 'margherita', name: 'Margherita', price_delta_cents: 0, dietary: [] },
      { key: 'hawaiian', name: 'Hawaiian', price_delta_cents: 100, dietary: [] },
    ] }],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 5, refund: [{ hours_before: 0, percent: 100 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
  });
  const ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
  app = await startAdminApp({ pool, ctx });
  baseUrl = app.baseUrl;
});

after(async () => {
  await app.close();
  const { rows } = await migratePool.query('SELECT b.id FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.email = ANY($1)', [emails]);
  await cleanupBookings(migratePool, rows.map((r) => r.id));
  await migratePool.query('DELETE FROM customers WHERE email = ANY($1)', [emails]);
  await pool.end();
  await migratePool.end();
});

// A fake sign-in the way a venue would plug in Firebase: returns an ID token.
function newCustomer(label) {
  const email = `${label}-${sfx}-${randomUUID().slice(0, 6)}@example.invalid`;
  emails.push(email);
  return { email, token: Buffer.from(JSON.stringify({ uid: `flow-${email}`, email, role: 'customer' })).toString('base64') };
}
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), map: m };
}
function makeFlow({ who = newCustomer('c'), storage = memoryStorage(), fetchImpl, now, setTick } = {}) {
  const client = createClient({ baseUrl, fetch: fetchImpl ?? globalThis.fetch, retryBaseMs: 1 });
  const flow = createBookingFlow({ client, storage, auth: { signIn: async () => who.token }, quoteDebounceMs: 1, ...(now ? { now } : {}), ...(setTick ? { setTick, clearTick: () => {} } : {}) });
  const events = [];
  for (const e of ['step', 'ready', 'availability', 'quote', 'hold', 'payment-ready', 'payment-pending', 'confirmed', 'expired', 'slot-unavailable', 'error', 'validation', 'resumed', 'resume-failed', 'restarted', 'payment-error']) flow.on(e, (p) => events.push(e));
  return { flow, client, who, storage, events };
}

// Walk the journey up to (but not including) the pay step.
async function toReview(f, { date = nextDay(), start = '09:00', adults = 4 } = {}) {
  await f.flow.init();
  await f.flow.selectPackage('party');
  await f.flow.loadMonth('2027-03');
  await f.flow.selectDate(date);
  assert.ok(f.flow.selectSlot(start));
  assert.equal(await f.flow.next(), true); // slot -> guests
  f.flow.setGuests({ adults, children: 0 });
  // split_across_variants: the variant quantities must add up to the target, so
  // they have to follow `adults` rather than being a fixed 3 + 1.
  f.flow.setAddon('pizza', [{ variant_key: 'margherita', quantity: adults - 1 }, { variant_key: 'hawaiian', quantity: 1 }], adults);
  await f.flow.refreshQuote();
  assert.equal(await f.flow.next(), true); // guests -> details
  f.flow.setCustomer({ name: 'Flow Tester', phone: '021 555 0123' });
  assert.equal(await f.flow.next(), true); // details -> (sign in) -> review
  return f.flow.getState();
}

describe('the whole journey, headless', () => {
  test('package to confirmed through flow.js only, with server-priced quote and one hold deadline', async () => {
    const f = makeFlow();
    const review = await toReview(f);
    assert.equal(review.step, 'review');
    assert.equal(review.signed_in, true);
    // 4 guests x $10 + 4 pizzas x $20 + $1 hawaiian delta = 12100 cents, priced by the server, not the client
    assert.equal(review.quote.total_cents, 4000 + 8000 + 100);
    assert.equal(review.customer.email, f.who.email, 'profile prefilled from /me after sign-in');

    assert.equal(await f.flow.next(), true); // review -> hold -> pay
    const pay = f.flow.getState();
    assert.equal(pay.step, 'pay');
    assert.ok(pay.hold.expires_at.endsWith('Z'));
    assert.ok(pay.payment.client_secret);
    assert.equal(pay.payment.amount_cents, review.quote.total_cents);
    assert.ok(pay.countdown.remaining_ms > 14 * 60_000 && pay.countdown.remaining_ms <= 15 * 60_000);

    // The "payment provider" succeeds (the fake processor's webhook), then the flow waits for confirmation.
    await f.client.request('POST', '/dev/simulate-payment', { body: { booking_id: pay.hold.booking.id } });
    await f.flow.completePayment();
    const done = f.flow.getState();
    assert.equal(done.step, 'confirmed');
    assert.equal(done.booking.state, 'confirmed');
    assert.equal(done.booking.payment_status, 'paid');
    assert.match(done.booking.ref, /^[A-Z2-9]{6}$/);
    assert.equal(f.storage.getItem('booking-flow'), null, 'saved state cleared once confirmed');
    assert.deepEqual(['ready', 'step', 'availability', 'quote', 'hold', 'payment-ready', 'confirmed'].filter((e) => !f.events.includes(e)), []);
    f.flow.destroy();
  });

  test('the same customer can see, quote and cancel through the client (my bookings)', async () => {
    const f = makeFlow();
    await toReview(f);
    await f.flow.next();
    const id = f.flow.getState().hold.booking.id;
    await f.client.request('POST', '/dev/simulate-payment', { body: { booking_id: id } });
    await f.flow.completePayment();
    const { bookings } = await f.client.listBookings();
    assert.ok(bookings.some((b) => b.id === id));
    const quote = await f.client.cancelQuote(id);
    assert.equal(typeof quote.refund_cents, 'number');
    const cancelled = await f.client.cancel(id);
    assert.equal(cancelled.booking.state, 'cancelled');
    f.flow.destroy();
  });
});

describe('validation, errors and retries', () => {
  test('each step refuses to advance with a clear field error', async () => {
    const f = makeFlow();
    await f.flow.init();
    assert.equal(await f.flow.next(), false, 'cannot leave the package step without a package');
    assert.ok(f.flow.getState().errors.package_key);
    await f.flow.selectPackage('party');
    assert.equal(await f.flow.next(), false, 'needs a date and time');
    await f.flow.selectDate(nextDay());
    assert.equal(f.flow.selectSlot('23:00'), false, 'a time that was not offered is refused');
    f.flow.selectSlot('09:00');
    await f.flow.next();
    f.flow.setGuests({ adults: 40, children: 0 });
    assert.equal(await f.flow.next(), false);
    assert.match(f.flow.getState().errors.guests, /At most 12/);
    f.flow.setGuests({ adults: 3, children: 0 });
    assert.equal(await f.flow.next(), false, 'a required food choice is missing');
    assert.ok(f.flow.getState().errors.addons);
    f.flow.setAddon('pizza', [{ variant_key: 'margherita', quantity: 2 }], 3);
    assert.equal(await f.flow.next(), false, 'a split that does not add up is blocked');
    assert.match(f.flow.getState().errors['addon:pizza'], /exactly 3/);
    f.flow.setAddon('pizza', [{ variant_key: 'margherita', quantity: 3 }], 3);
    assert.equal(await f.flow.next(), true);
    f.flow.setCustomer({ name: '', phone: '12' });
    assert.equal(await f.flow.next(), false);
    assert.ok(f.flow.getState().errors.name && f.flow.getState().errors.phone);
    f.flow.destroy();
  });

  test('a slot taken by someone else between review and pay sends the customer back to pick another', async () => {
    const a = makeFlow();
    const b = makeFlow();
    const date = nextDay();
    await toReview(a, { date, start: '10:00', adults: 3 });
    await toReview(b, { date, start: '10:00', adults: 3 }); // b reaches review; nothing is held yet
    assert.equal(await b.flow.next(), true); // b takes the slot first
    assert.equal(await a.flow.next(), false);
    const s = a.flow.getState();
    assert.equal(s.step, 'slot');
    assert.ok(a.events.includes('slot-unavailable'));
    assert.ok(!s.availability.slots.some((x) => x.local_start === '10:00'), 'availability was refreshed without the taken slot');
    assert.ok(s.errors.local_start);
    a.flow.destroy(); b.flow.destroy();
  });

  test('a double-tapped Pay creates exactly one hold', async () => {
    const f = makeFlow();
    await toReview(f);
    const [r1, r2] = await Promise.all([f.flow.next(), f.flow.next()]);
    assert.equal([r1, r2].filter(Boolean).length, 1);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.email = $1 AND b.state = 'held'", [f.who.email]);
    assert.equal(rows[0].n, 1);
    f.flow.destroy();
  });

  test('a network failure while taking the hold is retryable and never duplicates the booking (idempotency key reused)', async () => {
    let failNextHold = true;
    const flaky = async (url, init) => {
      if (failNextHold && String(url).endsWith('/api/v1/bookings') && init?.method === 'POST') { failNextHold = false; throw new TypeError('network down'); }
      return fetch(url, init);
    };
    const f = makeFlow({ fetchImpl: flaky });
    await toReview(f);
    // The client retries an idempotent hold on its own, so the customer never sees the blip.
    assert.equal(await f.flow.next(), true);
    assert.equal(f.flow.getState().step, 'pay');
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.email = $1", [f.who.email]);
    assert.equal(rows[0].n, 1);
    f.flow.destroy();
  });

  test('the client turns API errors into ApiError with the stable code and request id; GETs retry 503s', async () => {
    const client = createClient({ baseUrl, retryBaseMs: 1 });
    // assert.rejects requires the validator to return exactly true, not merely a truthy value.
    await assert.rejects(client.getBooking(randomUUID()), (e) => e instanceof ApiError && e.status === 401 && e.code === 'UNAUTHORIZED' && Boolean(e.requestId));
    let calls = 0;
    const flaky = createClient({ baseUrl, retryBaseMs: 1, fetch: async (u, i) => { calls += 1; if (calls < 3) return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'x', request_id: 'r' } }), { status: 503 }); return fetch(u, i); } });
    assert.ok((await flaky.getPackages()).packages.length);
    assert.equal(calls, 3);
  });
});

describe('resume, expiry and the single countdown', () => {
  test('a page refresh on the pay step resumes the same hold, the same deadline and a payment intent', async () => {
    const storage = memoryStorage();
    const who = newCustomer('resume');
    const f1 = makeFlow({ who, storage });
    await toReview(f1, { adults: 5 });
    await f1.flow.next();
    const before = f1.flow.getState();
    f1.flow.destroy(); // "refresh"

    const f2 = makeFlow({ who, storage });
    f2.client.setToken(who.token); // the venue's auth restored the session
    await f2.flow.init();
    const after = f2.flow.getState();
    assert.equal(after.step, 'pay');
    assert.equal(after.hold.booking.id, before.hold.booking.id);
    assert.equal(after.hold.expires_at, before.hold.expires_at, 'one deadline, never a new one');
    assert.ok(after.payment.client_secret);
    assert.ok(f2.events.includes('resumed'));
    f2.flow.destroy();
  });

  test('resuming without a session asks for sign-in instead of failing', async () => {
    const storage = memoryStorage();
    const who = newCustomer('nosession');
    const f1 = makeFlow({ who, storage });
    await toReview(f1);
    await f1.flow.next();
    f1.flow.destroy();
    const f2 = makeFlow({ who, storage }); // no token set
    await f2.flow.init();
    assert.equal(f2.flow.getState().step, 'details');
    assert.ok(f2.events.includes('resume-failed'));
    assert.equal(f2.flow.getState().selection.package_key, 'party', 'selections survive');
    f2.flow.destroy();
  });

  test('the countdown shows the server deadline even with a device clock 10 minutes fast, and expiry offers a restart with the same selections', async () => {
    const ticks = [];
    let offset = 10 * 60_000; // device clock runs fast
    const nowFn = () => Date.now() + offset;
    const f = makeFlow({ now: nowFn, setTick: (fn) => { ticks.push(fn); return ticks.length; } });
    await toReview(f);
    await f.flow.next();
    const s = f.flow.getState();
    assert.ok(s.countdown.remaining_ms > 14 * 60_000 && s.countdown.remaining_ms <= 15 * 60_000, `skew-corrected: ${s.countdown.remaining_ms}`);
    offset += 16 * 60_000; // time passes
    ticks.at(-1)();
    assert.equal(f.flow.getState().expired, true);
    assert.ok(f.events.includes('expired'));
    assert.equal(f.flow.getState().payment, null);
    await f.flow.restart({ keepSelection: true });
    const r = f.flow.getState();
    assert.equal(r.step, 'review');
    assert.equal(r.selection.local_start, '09:00');
    assert.equal(r.customer.name, 'Flow Tester');
    f.flow.destroy();
  });

  test('a declined card keeps the hold and surfaces a retryable payment error', async () => {
    const f = makeFlow();
    await toReview(f);
    await f.flow.next();
    f.flow.paymentFailed('Your card was declined.');
    const s = f.flow.getState();
    assert.equal(s.step, 'pay');
    assert.equal(s.error.code, 'PAYMENT_DECLINED');
    assert.ok(s.hold.expires_at);
    assert.ok(f.events.includes('payment-error'));
    await f.flow.abandon();
    assert.equal(f.flow.getState().hold, null);
    f.flow.destroy();
  });
});

describe('shared rules stay in step with the server', () => {
  test('client phone normalisation agrees with the server for a table of inputs', () => {
    for (const raw of ['021 555 0123', '+64 21 555 0123', '0064215550123', '(09) 123-4567', '12', 'abc', '', '+1 415 555 2671', '0800 123456', '+0123456789']) {
      let server = null;
      try { server = serverPhone(raw); } catch { server = null; }
      assert.equal(clientPhone(raw), server, `input "${raw}"`);
    }
  });

  test('validateStep is pure and STEPS is the documented order', () => {
    assert.deepEqual(STEPS, ['package', 'slot', 'guests', 'details', 'review', 'pay', 'confirmed']);
    const state = { packages: [], selection: { package_key: null, guests: { adults: 1, children: 0 }, addons: [] }, customer: { name: '', phone: '', email: '' }, quote: null, config: null };
    assert.equal(validateStep('package', state).ok, false);
  });
});
