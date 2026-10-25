// Public, read-only helpers for the booking flow and each venue's own site
// (BUILD.md 11.1): config, quotes, availability. Nothing here writes, and
// nothing here trusts a client-supplied price — quote() runs the same pure
// price() the write path re-runs.

import { z } from 'zod';
import { getPublicConfig, price } from '../../modules/catalogue/index.js';
import { listAvailability } from '../../modules/booking/index.js';
import { badRequest } from '../../lib/errors.js';

const GuestsSchema = z.object({ adults: z.number().int().nonnegative(), children: z.number().int().nonnegative().default(0) }).strict();
// `ticket_tiers` packages are priced by named tickets and derive their guest
// split from them, so `guests` is optional per-route and price() enforces which
// of the two a given package actually requires.
const TicketSchema = z.object({ tier_key: z.string().min(1).max(64), quantity: z.number().int().positive().max(1000) }).strict();
const BundleSchema = z
  .object({ bundle_key: z.string().min(1).max(64), composition_index: z.number().int().nonnegative().max(9).optional(), quantity: z.number().int().positive().max(1000) })
  .strict();
const AddonSelectionSchema = z
  .object({
    addon_key: z.string().min(1).max(64),
    selection_quantity: z.number().int().positive().optional(),
    variants: z.array(z.object({ variant_key: z.string().min(1).max(64), quantity: z.number().int().positive() }).strict()).min(1).max(50),
  })
  .strict();

export function registerPublicRoutes(router, { pool, ctx, clientConfig = {} }) {
  // Everything here is public by design (publishable key, Firebase web config).
  router.get('/api/v1/client-config', { auth: 'public' }, (req, res) => {
    res.json({
      authAdapter: clientConfig.authAdapter ?? 'dev',
      paymentsAdapter: clientConfig.paymentsAdapter ?? 'fake',
      stripePublishableKey: clientConfig.stripePublishableKey ?? null,
      firebaseWebConfig: clientConfig.firebaseWebConfig ?? null,
    });
  });

  router.get('/api/v1/config', { auth: 'public' }, (req, res) => {
    res.json({ ...getPublicConfig(ctx.config), server_now: ctx.time.now().toUTC().toISO() });
  });

  router.get('/api/v1/packages', { auth: 'public' }, (req, res) => {
    res.json({ packages: getPublicConfig(ctx.config).packages });
  });

  router.post(
    '/api/v1/quote',
    {
      auth: 'public',
      schema: {
        body: z
          .object({
            package_key: z.string().min(1).max(64),
            guests: GuestsSchema.optional(),
            tickets: z.array(TicketSchema).max(20).optional(),
            bundles: z.array(BundleSchema).max(20).optional(),
            addons: z.array(AddonSelectionSchema).max(50).optional(),
          })
          .strict(),
      },
    },
    (req, res) => {
      res.json(price(ctx.config, req.body));
    }
  );

  // Days of a month with at least one open slot (calendar fill-in), or the
  // slots of a single day. One query shape so the client never guesses.
  router.get(
    '/api/v1/availability',
    {
      auth: 'public',
      schema: {
        query: z
          .object({
            package_key: z.string().min(1).max(64),
            month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
            date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
            guests: z.coerce.number().int().positive().max(1000).default(1),
          })
          .strict(),
      },
    },
    async (req, res) => {
      const { packageKey, month, date, guests } = req.query;
      if (!month === !date) throw badRequest('pass exactly one of month or date');
      if (date) {
        res.json({ date, slots: await listAvailability(pool, ctx, { packageKey, localDate: date, guestsTotal: guests }) });
        return;
      }
      const [y, m] = month.split('-').map(Number);
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days = [];
      for (let d = 1; d <= daysInMonth; d += 1) {
        const localDate = `${month}-${String(d).padStart(2, '0')}`;
        const slots = await listAvailability(pool, ctx, { packageKey, localDate, guestsTotal: guests });
        days.push({ date: localDate, available: slots.length > 0 });
      }
      res.json({ month, days });
    }
  );

  // For a venue site's "next available" badge without duplicating logic.
  router.get('/api/v1/availability-summary', { auth: 'public' }, async (req, res) => {
    const out = [];
    for (const pkg of ctx.config.packages) {
      let next = null;
      const start = ctx.time.utcToLocal(ctx.time.now()).localDate;
      for (let i = 0; i < 60 && !next; i += 1) {
        const localDate = new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
        const slots = await listAvailability(pool, ctx, { packageKey: pkg.key, localDate, guestsTotal: 1 });
        if (slots.length) next = { date: localDate, localStart: slots[0].localStart };
      }
      out.push({ packageKey: pkg.key, next });
    }
    res.json({ packages: out });
  });
}
