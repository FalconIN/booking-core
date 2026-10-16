// Headless smoke test: walks the whole customer booking flow in a real
// browser (system Chrome via Playwright) against the real server, real
// Postgres (booking_test), the fake payments adapter and the dev auth adapter.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from '../../core/server.js';
import { createPool } from '../../core/lib/db.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';

let server;
let browser;
let baseUrl;
let migratePool;
const email = `smoke-${Date.now()}@example.com`;

before(async () => {
  const env = { ...process.env, VENUE_SLUG: 'wonderworld', DATABASE_URL: process.env.TEST_DATABASE_URL, NODE_ENV: 'test', AUTH_ADAPTER: 'dev', PAYMENTS_ADAPTER: 'fake', NOTIFY_ADAPTER: 'fake', LOG_LEVEL: 'fatal' };
  const { app } = await createServer(env);
  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: 'chrome' });
  migratePool = createPool({ connectionString: process.env.TEST_MIGRATE_DATABASE_URL });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
  const { rows } = await migratePool.query('SELECT b.id FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.email = $1', [email]);
  await cleanupBookings(migratePool, rows.map((r) => r.id));
  await migratePool.query('DELETE FROM customers WHERE email = $1', [email]);
  await migratePool.end();
  process.exit(process.exitCode ?? 0); // the app's pool has no handle here; do not hang the runner
});

test('customer walks package -> date/slot -> guests -> details -> review -> pay -> confirmation', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() === 404 && !r.url().endsWith('/favicon.ico')) errors.push('404 ' + r.url()); });
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text()); });

  await page.goto(`${baseUrl}/app/?package=whole_venue_hire`);

  // date + slot: skeleton resolves into days; pick the first open day then first slot
  const day = page.locator('.cal button:not([disabled])').first();
  await day.waitFor({ timeout: 15000 });
  await day.click();
  const slot = page.locator('.slot-grid button').first();
  await slot.waitFor();
  await slot.click();
  assert.equal(await slot.getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Next', exact: true }).click();

  // guests: live server quote appears in the price ticker
  const price = page.locator('.price').last();
  await page.waitForFunction(() => document.querySelector('.price:last-of-type')?.textContent === '$2899.00');
  assert.equal((await price.textContent()).trim(), '$2899.00');
  await page.getByRole('button', { name: 'Next', exact: true }).click();

  // details + dev sign-in
  await page.getByLabel('Your name').fill('Smoke Tester');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mobile number').fill('021 555 0123');
  await page.getByRole('button', { name: 'Sign in to continue' }).click();

  // review shows the server total, then take the hold
  await page.getByText('Total: $2899.00').waitFor();
  await page.getByRole('button', { name: 'Pay now' }).click();

  // pay: the single countdown is present and counting
  const timer = page.locator('[role="timer"]');
  await timer.waitFor();
  assert.match((await timer.textContent()).trim(), /^1[45]:\d\d$/);
  await page.getByRole('button', { name: 'Pay', exact: true }).click();

  // confirmation
  await page.getByRole('heading', { name: "You're booked" }).waitFor({ timeout: 15000 });
  assert.match((await page.locator('#ref').textContent()).trim(), /^[A-Z2-9]{6}$/);

  assert.deepEqual(errors, []);
  await page.close();
});
