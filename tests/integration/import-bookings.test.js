// CSV import (BUILD.md 8.8): dry-run writes nothing and reports row numbers;
// apply goes through createBooking (capacity enforced), records imported
// payments as manual rows with no notifications, and is idempotent.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateVenueConfig, computeConfigHash } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';
import { createPool } from '../../core/lib/db.js';
import { importBookings, MappingSchema, validateRow } from '../../core/modules/import/index.js';
import { parseCsv } from '../../core/modules/import/csv.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';

let pool;
let migratePool;
let ctx;
let mapping;
const suffix = Date.now().toString(36);
const actor = { uid: 'import-test', role: 'admin' };

before(async () => {
  pool = createPool({ connectionString: process.env.TEST_DATABASE_URL });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
  const slot = `slot_imp_${suffix}`;
  const config = validateVenueConfig({
    venue: { slug: 'imptest', name: 'Import Venue', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: slot, name: 'Room', kind: 'space', capacity: 1, exclusive: false }],
    packages: [{
      key: 'room_hire', name: 'Room hire', pricing: { model: 'flat', flat_cents: 10000 }, guests: { min: 1, max: 50, children_input: 'stepper' }, duration_min: 60,
      buffer_before_min: 0, buffer_after_min: 0, consumes: [{ resource: slot, units: 1 }],
      availability: { days: ['mon'], windows: [{ from: '09:00', to: '12:00' }], slot_interval_min: 60, lead_time_hours: 24, max_advance_days: 30 },
      requires_food_choice: false, addons: [],
    }],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 2, refund: [{ hours_before: 0, percent: 0 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
  });
  ctx = { config, configHash: computeConfigHash(config), time: createTimeService(config.venue.timezone) };
  mapping = MappingSchema.parse({
    columns: { externalRef: 'Ref', packageKey: 'Pkg', localDate: 'Date', localStart: 'Start', adults: 'Adults', children: 'Kids', name: 'Name', email: 'Email', phone: 'Phone', paid: 'Paid', status: 'Status' },
    packageMap: { Room: 'room_hire' },
    statusMap: { Cancelled: 'skip', Completed: 'completed' },
    dateFormat: 'DD/MM/YYYY',
  });
});

after(async () => {
  const { rows } = await migratePool.query("SELECT id FROM bookings WHERE source = 'import' AND external_ref LIKE $1", [`T${suffix}-%`]);
  await cleanupBookings(migratePool, rows.map((r) => r.id));
  await pool.end();
  await migratePool.end();
});

const header = 'Ref,Pkg,Date,Start,Adults,Kids,Name,Email,Phone,Paid,Status';
const ref = (n) => `T${suffix}-${n}`;
const csv = (...lines) => [header, ...lines].join('\n');
const count = async () => (await pool.query("SELECT count(*)::int AS n FROM bookings WHERE source = 'import' AND external_ref LIKE $1", [`T${suffix}-%`])).rows[0].n;

describe('csv parsing and row validation', () => {
  test('handles quotes, escaped quotes, embedded commas and CRLF', () => {
    const rows = parseCsv('a,b\r\n"x, y","say ""hi"""\r\n');
    assert.deepEqual(rows, [{ a: 'x, y', b: 'say "hi"' }]);
  });

  test('every validation error names the problem; the sample mapping parses', () => {
    const bad = validateRow({ Ref: '', Pkg: 'Nope', Date: '31/02/2026', Start: '25:00', Adults: 'x', Kids: '-1', Paid: 'abc' }, mapping, ctx.config);
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.length >= 6, bad.errors.join('|'));
    assert.doesNotThrow(() => MappingSchema.parse(JSON.parse(readFileSync(new URL('../../scripts/samples/import-mapping.sample.json', import.meta.url), 'utf8'))));
    assert.ok(parseCsv(readFileSync(new URL('../../scripts/samples/import-bookings.sample.csv', import.meta.url), 'utf8')).length >= 3);
  });
});

describe('importBookings', () => {
  test('dry-run writes nothing, but reports creates, skips and errors with row numbers', async () => {
    const text = csv(`${ref(1)},Room,07/12/2026,10:00,2,0,A,a-${suffix}@example.invalid,,100,`, `${ref(2)},Room,07/12/2026,10:00,2,0,B,b@example.invalid,,0,Cancelled`, `${ref(3)},Nope,07/12/2026,10:00,2,0,C,,,0,`);
    const r = await importBookings(pool, ctx, { csvText: text, mapping, apply: false, actor });
    assert.equal(r.applied, false);
    assert.deepEqual(r.created.map((c) => c.row), [2]);
    assert.deepEqual(r.skipped.map((c) => [c.row, c.reason]), [[3, 'status mapped to skip']]);
    assert.equal(r.errors[0].row, 4);
    assert.match(r.errors[0].errors.join(), /unknown package/);
    assert.equal(await count(), 0, 'a dry run must write nothing');
  });

  test('apply creates confirmed bookings (past dates allowed), imported manual payment, no notifications; re-run creates nothing', async () => {
    const text = csv(`${ref(10)},Room,05/10/2026,10:00,3,1,Pat,pat-${suffix}@example.invalid,021 555 0150,100.00,Completed`, `${ref(11)},Room,14/12/2026,10:00,3,0,Pat,pat-${suffix}@example.invalid,,0,`);
    const first = await importBookings(pool, ctx, { csvText: text, mapping, apply: true, actor });
    assert.deepEqual(first.errors, []);
    assert.equal(first.created.length, 2);
    const { rows } = await pool.query("SELECT * FROM bookings WHERE source = 'import' AND external_ref LIKE $1 ORDER BY external_ref", [`T${suffix}-%`]);
    assert.equal(rows[0].state, 'completed');
    assert.equal(rows[0].payment_status, 'paid');
    assert.equal(rows[1].state, 'confirmed');
    assert.equal(rows[1].payment_status, 'unpaid');
    assert.equal(rows[0].customer_id, rows[1].customer_id, 'same email reuses one customer');

    const pays = await pool.query('SELECT provider, method, kind FROM payments WHERE booking_id = $1', [rows[0].id]);
    assert.deepEqual(pays.rows, [{ provider: 'manual', method: 'imported', kind: 'manual' }]);
    const outbox = await pool.query("SELECT count(*)::int AS n FROM notifications_outbox WHERE dedupe_key LIKE ANY($1)", [rows.map((b) => `booking:${b.id}:%`)]);
    assert.equal(outbox.rows[0].n, 0, 'import must never send or queue notifications');

    const again = await importBookings(pool, ctx, { csvText: text, mapping, apply: true, actor });
    assert.equal(again.created.length, 0);
    assert.equal(again.skipped.length, 2);
    assert.match(again.skipped[0].reason, /already imported as/);
    assert.equal(await count(), 2);
  });

  test('a capacity conflict is reported, never forced', async () => {
    const text = csv(`${ref(20)},Room,21/12/2026,10:00,2,0,X,,,0,`, `${ref(21)},Room,21/12/2026,10:00,2,0,Y,,,0,`);
    const first = await importBookings(pool, ctx, { csvText: text, mapping, apply: true, actor });
    assert.equal(first.created.length, 1);
    assert.equal(first.errors.length, 1);
    assert.equal(first.errors[0].row, 3);
    assert.match(first.errors[0].errors[0], /capacity|capacity conflict|capacity/i);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM bookings WHERE external_ref = $1", [ref(21)])).rows[0].n, 0);
  });
});
