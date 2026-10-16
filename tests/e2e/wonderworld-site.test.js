// BUILD.md 11.5 for Wonder World: screenshots at 390/768/1440 of the site and
// every flow step, interaction tests, and a performance measurement recorded
// to docs/perf-wonderworld.json. Real server, real Postgres (booking_test),
// fake payments, dev auth, system Chrome.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { createServer } from '../../core/server.js';
import { createPool } from '../../core/lib/db.js';
import { cleanupBookings } from '../helpers/booking-fixtures.js';

const SHOTS = new URL('../../docs/screenshots/wonderworld/', import.meta.url);
const WIDTHS = [[390, 844], [768, 1024], [1440, 900]];
let server;
let browser;
let baseUrl;
let migratePool;
const email = `site-${Date.now()}@example.com`;

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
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
  process.exit(process.exitCode ?? 0);
});

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...opts });
  await ctx.addInitScript(() => { try { sessionStorage.setItem('wwSeen', '1'); } catch { /* ignore */ } });
  return { ctx, page: await ctx.newPage() };
}

describe('screenshots (390 / 768 / 1440)', () => {
  test('site home and every booking-flow step', async () => {
    for (const [width, height] of WIDTHS) {
      const { ctx, page } = await newPage({ viewport: { width, height } });
      const shot = (name, full = true) => page.screenshot({ path: new URL(`${name}-${width}.png`, SHOTS).pathname.replace(/^\/([A-Za-z]:)/, '$1'), fullPage: full });
      await page.goto(`${baseUrl}/`);
      await page.locator('.zone').first().waitFor();
      await page.locator('.pkg').first().waitFor();
      await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 400) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } window.scrollTo(0, 0); });
      await page.waitForTimeout(700);
      await shot('site-home');

      await page.goto(`${baseUrl}/app/`);
      await page.getByRole('button', { name: 'Choose' }).first().waitFor();
      await shot('flow-1-package');
      await page.getByRole('button', { name: 'Choose' }).first().click();
      const day = page.locator('.cal button:not([disabled])').first();
      await day.waitFor({ timeout: 15000 });
      await day.click();
      const slot = page.locator('.slot-grid button').first();
      await slot.waitFor();
      await slot.click();
      await shot('flow-2-date');
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.price:last-of-type')?.textContent === '$2899.00');
      await shot('flow-3-guests');
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.getByLabel('Your name').fill('Shot Tester');
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Mobile number').fill('021 555 0123');
      await shot('flow-4-details');
      await page.getByRole('button', { name: 'Sign in to continue' }).click();
      await page.getByText('Total: $2899.00').waitFor();
      await shot('flow-5-review');
      await page.getByRole('button', { name: 'Pay now' }).click();
      await page.locator('[role="timer"]').waitFor();
      await shot('flow-6-pay');
      await page.getByRole('button', { name: 'Pay', exact: true }).click();
      await page.getByRole('heading', { name: "You're booked" }).waitFor({ timeout: 15000 });
      await shot('flow-7-done');
      await ctx.close();
    }
  });
});

describe('interaction tests', () => {
  test('hover and press change a primary button visibly', async () => {
    const { ctx, page } = await newPage();
    await page.goto(`${baseUrl}/`);
    const btn = page.locator('.hero .btn-primary').first();
    const style = () => btn.evaluate((e) => { const c = getComputedStyle(e); return `${c.transform}|${c.boxShadow}`; });
    const rest = await style();
    await btn.hover();
    await page.waitForTimeout(400);
    const hover = await style();
    assert.notEqual(hover, rest, 'hover state must differ');
    await page.mouse.down();
    await page.waitForTimeout(400);
    const pressed = await style();
    await page.mouse.up();
    assert.notEqual(pressed, hover, 'press state must differ from hover');
    await ctx.close();
  });

  test('lightbox opens, navigates and closes by keyboard, returning focus', async () => {
    const { ctx, page } = await newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${baseUrl}/`);
    const tile = page.locator('.tile').first();
    await tile.focus();
    await page.keyboard.press('Enter');
    const dlg = page.locator('dialog.lightbox');
    await dlg.waitFor();
    const first = await dlg.locator('img').getAttribute('src');
    await page.keyboard.press('ArrowRight');
    assert.notEqual(await dlg.locator('img').getAttribute('src'), first);
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'tile');
    await ctx.close();
  });

  test('FAQ accordion toggles with aria-expanded and shows the panel', async () => {
    const { ctx, page } = await newPage();
    await page.goto(`${baseUrl}/`);
    const btn = page.locator('.faq-item button').first();
    await btn.waitFor();
    assert.equal(await btn.getAttribute('aria-expanded'), 'false');
    await btn.click();
    assert.equal(await btn.getAttribute('aria-expanded'), 'true');
    assert.ok(await page.locator('.faq-panel').first().isVisible());
    await btn.click();
    assert.equal(await btn.getAttribute('aria-expanded'), 'false');
    await ctx.close();
  });

  test('skeleton appears while packages load, then resolves to the real cards', async () => {
    const { ctx, page } = await newPage();
    await page.route('**/api/public/packages', async (route) => { await new Promise((r) => setTimeout(r, 900)); await route.continue(); });
    await page.goto(`${baseUrl}/`);
    await page.locator('#package-list .skeleton').waitFor({ timeout: 3000 });
    await page.locator('#package-list .pkg').first().waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#package-list .skeleton').count(), 0);
    await ctx.close();
  });

  test('sticky Book now appears only after the hero scrolls away (mobile)', async () => {
    const { ctx, page } = await newPage();
    await page.goto(`${baseUrl}/`);
    await page.locator('.pkg').first().waitFor();
    assert.equal(await page.locator('#sticky.is-visible').count(), 0);
    await page.evaluate(() => window.scrollTo(0, document.getElementById('packages').offsetTop));
    await page.locator('#sticky.is-visible').waitFor({ timeout: 3000 });
    await ctx.close();
  });

  test('ball-pit trail drops balls on tap (capped) ...', async () => {
    const { ctx, page } = await newPage();
    await page.goto(`${baseUrl}/`);
    const box = await page.locator('#hero').boundingBox();
    await page.mouse.click(box.x + 60, box.y + 60);
    await page.waitForTimeout(150);
    assert.ok((await page.locator('#trail .ball').count()) >= 1);
    for (let i = 0; i < 30; i += 1) await page.mouse.click(box.x + 40 + i * 5, box.y + 80);
    assert.ok((await page.locator('#trail .ball').count()) <= 40);
    await ctx.close();
  });

  test('... and with prefers-reduced-motion there are no balls and no running animations', async () => {
    const { ctx, page } = await newPage({ reducedMotion: 'reduce' });
    await page.goto(`${baseUrl}/`);
    const box = await page.locator('#hero').boundingBox();
    await page.mouse.click(box.x + 60, box.y + 60);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#trail .ball').count(), 0);
    const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
    assert.equal(running, 0);
    await ctx.close();
  });
});

describe('performance budget (mobile viewport, unthrottled local run)', () => {
  test('LCP < 2.5s, CLS < 0.1, JS < 150KB gzip; numbers recorded', async () => {
    const { ctx, page } = await newPage();
    await page.addInitScript(() => {
      window.__perf = { lcp: 0, cls: 0 };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    });
    let jsBytes = 0;
    page.on('response', async (r) => {
      if (/\.js(\?|$)/.test(r.url()) && r.status() === 200) jsBytes += gzipSync(await r.body()).length;
    });
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const perf = await page.evaluate(() => window.__perf);
    const record = { page: 'wonderworld home, 390px, unthrottled local run (not a Lighthouse score)', lcp_ms: Math.round(perf.lcp), cls: Number(perf.cls.toFixed(4)), js_gzip_kb: Number((jsBytes / 1024).toFixed(1)) };
    writeFileSync(new URL('../../docs/perf-wonderworld.json', import.meta.url), `${JSON.stringify(record, null, 2)}\n`);
    assert.ok(record.lcp_ms < 2500, `LCP ${record.lcp_ms}ms`);
    assert.ok(record.cls < 0.1, `CLS ${record.cls}`);
    assert.ok(record.js_gzip_kb < 150, `JS ${record.js_gzip_kb}KB gzip`);
    await ctx.close();
  });
});
