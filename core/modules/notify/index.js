// Notifications module (BUILD.md 8.5). Owns `notifications_outbox`. Other
// modules never import this one directly — they emit on the shared event
// bus (core/lib/events.js) after their own transaction has already
// committed, and this module listens. That's what makes "a notification
// failure never blocks or rolls back a booking" true structurally, not
// just by convention: by the time any of this code runs, the booking/
// payment change it's reacting to is already durable.

import { newId } from '../../lib/ids.js';
import { withTransaction } from '../../lib/db.js';
import { formatNZD } from '../../lib/money.js';
import { getPackage } from '../catalogue/index.js';
import { render, resolveTemplates } from './templates.js';

const MAX_ATTEMPTS = 8;
const BACKOFF_BASE_SEC = 30; // 30s, 60s, 120s, 240s, ... capped by MAX_ATTEMPTS

function backoffSeconds(attempts) {
  return BACKOFF_BASE_SEC * 2 ** Math.max(0, attempts - 1);
}

// core/lib/db.js configures pg to return DATE columns as plain
// 'YYYY-MM-DD' strings, never a JS Date (Date.toISOString() silently
// shifts the calendar date on any server not running in UTC). The Date
// branch here is defense in depth, using LOCAL getters to match how such
// a Date would have been constructed.
function formatLocalDate(value) {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}
function formatLocalTime(value) {
  return String(value).slice(0, 5);
}

// Outbox rows store the already-rendered message (BUILD.md: "dedupe_key
// like booking:<id>:confirmation. A duplicate key is silently ignored").
// Rendering happens once, at enqueue time, from whatever the templates
// said then — like a booking's pricing_snapshot, an already-queued message
// is never re-rendered against config that might change before it sends.
export async function enqueue(pool, { dedupeKey, channel, template, payload }) {
  const { rows } = await pool.query(
    `INSERT INTO notifications_outbox (id, dedupe_key, channel, template, payload, status, attempts, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, 'pending', 0, now())
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [newId(), dedupeKey, channel, template, JSON.stringify(payload)]
  );
  return { enqueued: rows.length > 0 };
}

async function loadBookingWithCustomer(pool, bookingId) {
  const { rows } = await pool.query(
    `SELECT b.*, c.name AS customer_name, c.email AS customer_email, c.phone_e164 AS customer_phone
       FROM bookings b JOIN customers c ON c.id = b.customer_id
       WHERE b.id = $1`,
    [bookingId]
  );
  return rows[0] ?? null;
}

function buildMergeData(ctx, booking, pkg, totalCentsOverride) {
  return {
    name: booking.customer_name || 'there',
    ref: booking.ref,
    date: formatLocalDate(booking.local_date),
    time: formatLocalTime(booking.local_start),
    package: pkg?.name ?? booking.package_key,
    total: formatNZD(totalCentsOverride ?? booking.total_cents),
    manage_url: `${ctx.config.venue.domains[0]}/manage/${booking.ref}`,
  };
}

// Shared by every per-booking event below. `dedupeSuffix` must be unique
// per *distinct* occurrence of the event (e.g. a specific refund's id) —
// callers that can fire more than once per booking pass one in.
async function enqueueForBooking(pool, ctx, bookingId, eventKey, dedupeSuffix, { totalCentsOverride } = {}) {
  const booking = await loadBookingWithCustomer(pool, bookingId);
  if (!booking) return;
  const pkg = getPackage(ctx.config, booking.package_key);
  const templates = resolveTemplates(ctx.config);
  const t = templates[eventKey];
  if (!t) return;
  const mergeData = buildMergeData(ctx, booking, pkg, totalCentsOverride);

  if (t.sms && ctx.config.notifications.sms.enabled && booking.customer_phone) {
    await enqueue(pool, {
      dedupeKey: `booking:${bookingId}:${dedupeSuffix}:sms`,
      channel: 'sms',
      template: eventKey,
      payload: { to: booking.customer_phone, body: render(t.sms, mergeData) },
    });
  }
  if (t.email && ctx.config.notifications.email.enabled && booking.customer_email) {
    await enqueue(pool, {
      dedupeKey: `booking:${bookingId}:${dedupeSuffix}:email`,
      channel: 'email',
      template: eventKey,
      payload: { to: booking.customer_email, subject: render(t.email.subject, mergeData), body: render(t.email.body, mergeData) },
    });
  }
}

export const enqueueBookingConfirmed = (pool, ctx, bookingId) => enqueueForBooking(pool, ctx, bookingId, 'booking_confirmed', 'confirmation');
export const enqueuePaymentFailed = (pool, ctx, bookingId) => enqueueForBooking(pool, ctx, bookingId, 'payment_failed', 'payment_failed');
export const enqueueCancelled = (pool, ctx, bookingId) => enqueueForBooking(pool, ctx, bookingId, 'cancelled', 'cancelled');
export const enqueueRefunded = (pool, ctx, bookingId, amountCents, refundId) =>
  enqueueForBooking(pool, ctx, bookingId, 'refunded', `refunded:${refundId}`, { totalCentsOverride: amountCents });
export const enqueueLatePaymentAutoRefund = (pool, ctx, bookingId, amountCents, refundId) =>
  enqueueForBooking(pool, ctx, bookingId, 'late_payment_auto_refund', `late_refund:${refundId}`, { totalCentsOverride: amountCents });

// Reminders (BUILD.md: "reminder (configurable hours before)") are
// proactive — nothing "happens" to trigger one, so the worker polls for
// bookings entering each configured window rather than reacting to an
// event. The window (15 min) only needs to be wider than the worker's poll
// interval; re-entering it on a later tick is a safe no-op (dedupe_key is
// the same every time for the same booking + offset).
export async function sendDueReminders(pool, ctx) {
  let enqueued = 0;
  for (const hours of ctx.config.notifications.reminder_hours_before) {
    const { rows } = await pool.query(
      `SELECT id FROM bookings
         WHERE state = 'confirmed'
           AND starts_at <= now() + ($1 || ' hours')::interval
           AND starts_at > now() + ($1 || ' hours')::interval - interval '15 minutes'`,
      [hours]
    );
    for (const row of rows) {
      const { enqueued: didEnqueue } = await enqueueReminderOnce(pool, ctx, row.id, hours);
      if (didEnqueue) enqueued += 1;
    }
  }
  return enqueued;
}

async function enqueueReminderOnce(pool, ctx, bookingId, hoursBefore) {
  const booking = await loadBookingWithCustomer(pool, bookingId);
  if (!booking) return { enqueued: false };
  const pkg = getPackage(ctx.config, booking.package_key);
  const templates = resolveTemplates(ctx.config);
  const t = templates.reminder;
  if (!t) return { enqueued: false };
  const mergeData = buildMergeData(ctx, booking, pkg);
  let any = false;
  if (t.sms && ctx.config.notifications.sms.enabled && booking.customer_phone) {
    const r = await enqueue(pool, { dedupeKey: `booking:${bookingId}:reminder:${hoursBefore}h:sms`, channel: 'sms', template: 'reminder', payload: { to: booking.customer_phone, body: render(t.sms, mergeData) } });
    any = any || r.enqueued;
  }
  if (t.email && ctx.config.notifications.email.enabled && booking.customer_email) {
    const r = await enqueue(pool, { dedupeKey: `booking:${bookingId}:reminder:${hoursBefore}h:email`, channel: 'email', template: 'reminder', payload: { to: booking.customer_email, subject: render(t.email.subject, mergeData), body: render(t.email.body, mergeData) } });
    any = any || r.enqueued;
  }
  return { enqueued: any };
}

// Admin alerts (webhook failures, disputes, backup failures) go to the
// venue's own contact email — never templated/branded, since these are
// operational messages to staff, not customer-facing comms.
export async function enqueueAdminAlert(pool, ctx, { subject, body }) {
  const to = ctx.config.venue.contact.email;
  if (!to || to === 'TODO' || to.startsWith('TODO(verify)')) return { enqueued: false }; // nothing to alert to yet
  return enqueue(pool, {
    dedupeKey: `admin_alert:${newId()}`, // alerts are never deduped against each other
    channel: 'email',
    template: 'admin_alert',
    payload: { to, subject: `[ALERT] ${subject}`, body },
  });
}

// Worker poll loop entry point. Claims pending, due rows with
// FOR UPDATE SKIP LOCKED (safe to run from more than one worker instance —
// hard rule 5), sends each, and records the result. BUILD.md: "retries
// with exponential backoff and a maximum attempts cap, stores the provider
// message id, and records the last error."
// `dedupeKeyPrefix` is optional and rarely needed in production (a worker
// normally wants every due row) — it exists so a deployment could shard
// outbox processing, and incidentally is also what makes this function
// safe to exercise from parallel test files sharing one outbox table
// (tests pass a prefix unique to themselves instead of racing everyone
// else's pending rows).
export async function sendDue(pool, adapters, { limit = 20, dedupeKeyPrefix } = {}) {
  return withTransaction(pool, async (client) => {
    const { rows } = dedupeKeyPrefix
      ? await client.query(
          `SELECT * FROM notifications_outbox WHERE status = 'pending' AND next_attempt_at <= now() AND dedupe_key LIKE $1 ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
          [`${dedupeKeyPrefix}%`, limit]
        )
      : await client.query(
          `SELECT * FROM notifications_outbox WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
          [limit]
        );

    let sent = 0;
    let failed = 0;
    for (const row of rows) {
      const adapter = adapters[row.channel];
      try {
        const result = await adapter.send(row.payload);
        await client.query(`UPDATE notifications_outbox SET status = 'sent', attempts = attempts + 1, provider_ref = $1 WHERE id = $2`, [result.providerMessageId, row.id]);
        sent += 1;
      } catch (err) {
        const attempts = row.attempts + 1;
        const lastError = String(err?.message ?? err).slice(0, 2000);
        if (attempts >= MAX_ATTEMPTS) {
          await client.query(`UPDATE notifications_outbox SET status = 'failed', attempts = $1, last_error = $2 WHERE id = $3`, [attempts, lastError, row.id]);
        } else {
          await client.query(
            `UPDATE notifications_outbox SET attempts = $1, last_error = $2, next_attempt_at = now() + ($3 || ' seconds')::interval WHERE id = $4`,
            [attempts, lastError, backoffSeconds(attempts), row.id]
          );
        }
        failed += 1;
      }
    }
    return { claimed: rows.length, sent, failed };
  });
}

// Subscribes to the events payments (and later, edit/move/cancel in
// Phase 6) emit on the shared bus. Payments never imports this module —
// "adding ... a new notification touches one module only" (ARCHITECTURE.md).
export function wireNotifications(bus, pool, ctx) {
  bus.on('booking.confirmed', ({ bookingId }) => enqueueBookingConfirmed(pool, ctx, bookingId));
  bus.on('payment.failed', ({ bookingId }) => enqueuePaymentFailed(pool, ctx, bookingId));
  bus.on('booking.canceled', ({ bookingId }) => enqueueCancelled(pool, ctx, bookingId));
  bus.on('payment.refunded', ({ bookingId, amountCents, refundId }) => enqueueRefunded(pool, ctx, bookingId, amountCents, refundId));
  bus.on('payment.late_refund', ({ bookingId, amountCents, refundId }) => enqueueLatePaymentAutoRefund(pool, ctx, bookingId, amountCents, refundId));
  // One generic admin-alert event — the emitter (payments, webhooks, ...)
  // builds its own human-readable subject/body; this module just routes it.
  bus.on('admin.alert', ({ subject, body }) => enqueueAdminAlert(pool, ctx, { subject, body }));
}
