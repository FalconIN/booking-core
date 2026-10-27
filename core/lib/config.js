// Config is validated at boot with a strict schema (hard rule 6). Invalid
// config means the process refuses to start with a clear message. This file
// is the sole source other modules query for env, package/resource/policy
// data — nobody reads venue.json or process.env directly outside here.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

// Placeholder support per D0.1: real WWW facts not available without
// reference/www stay literal "TODO(verify)" / "TODO" rather than invented.
// `todoOr` lets a field be a real value of the given shape, OR an explicit
// placeholder string, so config validation doesn't force us to invent data.
function todoOr(schema) {
  return z.union([z.literal('TODO'), z.string().startsWith('TODO(verify)'), schema]);
}

const TIME_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

// BUILD.md 8.5: the only merge fields a template may use. "Unknown merge
// fields fail validation at boot" — checked below, not at send time, so a
// typo in venue.json is caught the moment the venue config loads, not the
// first time a real customer would have seen a broken message.
export const MERGE_FIELD_WHITELIST = ['name', 'ref', 'date', 'time', 'package', 'total', 'manage_url'];
// Matches any {{token}}, not just whitelisted ones — a token containing a
// digit or other character outside the whitelist's own naming style must
// still be CAUGHT as unknown, not silently skipped and left as literal
// "{{...}}" text in a message a real customer would see.
const MERGE_FIELD_PATTERN = /\{\{\s*([^}\s]+)\s*\}\}/g;

// The notification events BUILD.md 8.5 names. `edited`/`moved` have no
// trigger yet (Phase 6 builds edit/move) — their templates still validate
// now so a venue's full message set can be written once, but nothing
// sends them until that phase exists (see DECISIONS.md).
export const NOTIFICATION_EVENTS = [
  'booking_confirmed',
  'payment_failed',
  'edited',
  'moved',
  'cancelled',
  'refunded',
  'reminder',
  'late_payment_auto_refund',
];

const EmailTemplateSchema = z.object({ subject: z.string().min(1), body: z.string().min(1) });

const NotificationEventTemplateSchema = z
  .object({ sms: z.string().min(1).optional(), email: EmailTemplateSchema.optional() })
  .strict()
  .superRefine((t, ctx) => {
    if (!t.sms && !t.email) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a template needs at least one of "sms" or "email"' });
    }
  });

const TemplatesSchema = z.object(Object.fromEntries(NOTIFICATION_EVENTS.map((event) => [event, NotificationEventTemplateSchema]))).strict();

function checkMergeFields(str, ctx, path) {
  for (const match of str.matchAll(MERGE_FIELD_PATTERN)) {
    const field = match[1];
    if (!MERGE_FIELD_WHITELIST.includes(field)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `unknown merge field "{{${field}}}" — allowed: ${MERGE_FIELD_WHITELIST.join(', ')}` });
    }
  }
}

// Scans every template string in a validated (non-"TODO") templates object
// for merge fields outside the whitelist. Called from the top-level
// superRefine, where ctx.addIssue paths are relative to the whole config.
function checkAllTemplateMergeFields(templates, ctx) {
  if (typeof templates === 'string') return; // "TODO" / "TODO(verify)..."
  for (const event of NOTIFICATION_EVENTS) {
    const t = templates[event];
    if (!t) continue;
    if (t.sms) checkMergeFields(t.sms, ctx, ['notifications', 'templates', event, 'sms']);
    if (t.email) {
      checkMergeFields(t.email.subject, ctx, ['notifications', 'templates', event, 'email', 'subject']);
      checkMergeFields(t.email.body, ctx, ['notifications', 'templates', event, 'email', 'body']);
    }
  }
}

const WindowSchema = z
  .object({ from: z.string().regex(TIME_HHMM), to: z.string().regex(TIME_HHMM) })
  .superRefine((w, ctx) => {
    if (w.from >= w.to) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `window "from" (${w.from}) must be before "to" (${w.to})` });
    }
  });

// A per-weekday override, optionally limited to a DATE RANGE so a venue can
// describe a season (school holidays, a Christmas period) whose hours differ
// from term time. `from`/`to` are inclusive 'YYYY-MM-DD' local dates and must
// be given together. A season override beats a plain weekday override for any
// date inside its range, which is what makes "normally closed Tuesdays, open
// in the holidays" expressible.
const AvailabilityOverrideSchema = z
  .object({
    days: z.array(z.enum(WEEKDAYS)).min(1),
    season: z.string().min(1).max(60).optional(),
    from: z.string().regex(DATE_YYYY_MM_DD).optional(),
    to: z.string().regex(DATE_YYYY_MM_DD).optional(),
    windows: z.array(WindowSchema).min(1).optional(),
    explicit_slots: z.array(z.string().regex(TIME_HHMM)).optional(),
    slot_interval_min: z.number().int().positive().optional(),
  })
  .superRefine((o, ctx) => {
    if ((o.from === undefined) !== (o.to === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'an availability override needs both "from" and "to", or neither' });
    }
    if (o.from && o.to && o.from > o.to) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `availability override range ends before it starts (${o.from} to ${o.to})` });
    }
  });

const AvailabilitySchema = z
  .object({
    days: z.array(z.enum(WEEKDAYS)).min(1),
    windows: z.array(WindowSchema).min(1).optional(),
    explicit_slots: z.array(z.string().regex(TIME_HHMM)).optional(),
    slot_interval_min: z.number().int().positive().optional(),
    lead_time_hours: z.number().int().nonnegative(),
    max_advance_days: z.number().int().positive(),
    overrides: z.array(AvailabilityOverrideSchema).optional(),
  })
  .superRefine((a, ctx) => {
    if (!a.windows && !a.explicit_slots) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'availability needs either "windows" or "explicit_slots"' });
    }
    if (a.windows && !a.explicit_slots && !a.slot_interval_min) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'availability with "windows" needs "slot_interval_min" unless "explicit_slots" is given' });
    }
  });

const ResourceSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(['space', 'room', 'staff', 'equipment']),
  capacity: z.number().int().positive(),
  exclusive: z.boolean(),
});

const ConsumesSchema = z.object({
  resource: z.string().min(1), // resource key, or "*" meaning every resource
  units: z.union([z.literal('per_guest'), z.literal('all'), z.number().int().positive()]),
});

// One named, separately-priced ticket type (adult / concession / child / ...).
// `counts_as` is what the tier contributes to the adult/child split every other
// part of the engine already speaks (capacity, guest limits, run sheets).
// Tier and bundle keys must be lowercase snake_case. A bundle's `compositions`
// is a MAP keyed by tier key, and the v1 wire format snake-cases object keys on
// the way out (core/lib/case.js) — which would silently rewrite a camelCase tier
// key into something the config no longer contains. Restricting the key shape
// keeps that conversion lossless instead of relying on authors never using caps.
const TICKET_KEY = /^[a-z][a-z0-9_]*$/;

const TicketTierSchema = z.object({
  key: z.string().min(1).max(64).regex(TICKET_KEY, 'ticket tier key must be lowercase snake_case'),
  name: z.string().min(1).max(100),
  price_cents: z.number().int().nonnegative(),
  counts_as: z.enum(['adult', 'child']),
});

// A fixed-price bundle of tiers, typically cheaper than its parts. Each
// composition is one valid way to make the bundle up ({ tier_key: count }),
// so "2 adults + 2 kids OR 1 adult + 3 kids" is two compositions, and the
// customer picks which one they are buying.
const TicketBundleSchema = z.object({
  key: z.string().min(1).max(64).regex(TICKET_KEY, 'ticket bundle key must be lowercase snake_case'),
  name: z.string().min(1).max(100),
  price_cents: z.number().int().nonnegative(),
  compositions: z.array(z.record(z.string().min(1).max(64).regex(TICKET_KEY, 'composition tier key must be lowercase snake_case'), z.number().int().positive())).min(1).max(10),
});

const PricingSchema = z.discriminatedUnion('model', [
  z.object({ model: z.literal('flat'), flat_cents: z.number().int().nonnegative(), minimum_total_cents: z.number().int().nonnegative().optional() }),
  z.object({ model: z.literal('per_guest'), per_guest_cents: z.number().int().nonnegative(), minimum_total_cents: z.number().int().nonnegative().optional() }),
  z.object({
    model: z.literal('per_child_plus_adult'),
    adult_cents: z.number().int().nonnegative(),
    child_cents: z.number().int().nonnegative(),
    minimum_total_cents: z.number().int().nonnegative().optional(),
  }),
  // Named tiers priced independently, plus optional bundles. The guest split is
  // DERIVED from the chosen tickets, so the client never supplies guest counts
  // for this model and cannot contradict what it is paying for.
  // Tier/bundle cross-checks (unknown tier keys, duplicates, collisions) run in
  // the venue-level superRefine below: a discriminatedUnion member must stay a
  // plain object, or zod cannot read the discriminator off it.
  z.object({
    model: z.literal('ticket_tiers'),
    tiers: z.array(TicketTierSchema).min(1).max(20),
    bundles: z.array(TicketBundleSchema).max(20).optional(),
  }),
]);

// Validates one package's ticket_tiers pricing. Called from the venue-level
// superRefine so a bad bundle fails at boot, never at sell time.
function checkTicketTiers(pricing, ctx, path) {
  const tierKeys = new Set();
  for (const t of pricing.tiers) {
    if (tierKeys.has(t.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `duplicate ticket tier key "${t.key}"` });
    tierKeys.add(t.key);
  }
  const bundleKeys = new Set();
  for (const b of pricing.bundles ?? []) {
    if (bundleKeys.has(b.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `duplicate ticket bundle key "${b.key}"` });
    bundleKeys.add(b.key);
    if (tierKeys.has(b.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `bundle key "${b.key}" collides with a tier key` });
    b.compositions.forEach((composition, i) => {
      const entries = Object.entries(composition);
      if (entries.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `bundle "${b.key}" composition ${i} is empty` });
      for (const [tierKey] of entries) {
        if (!tierKeys.has(tierKey)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `bundle "${b.key}" composition ${i} references unknown tier "${tierKey}"` });
        }
      }
    });
  }
}

// An optional part-payment taken online, with the balance owing later (on
// arrival or via an adjustment). Deposits are per PACKAGE, not per venue, so a
// venue can take full payment for a walk-up product and a deposit for the large
// group booking it cannot resell at short notice.
//
// `percent` and `fixed_cents` are mutually exclusive. `min_cents` floors a
// percentage deposit. `non_refundable` excludes the deposit from the refund the
// cancellation policy would otherwise give back.
const DepositSchema = z
  .object({
    percent: z.number().int().positive().max(100).optional(),
    fixed_cents: z.number().int().positive().optional(),
    min_cents: z.number().int().nonnegative().optional(),
    non_refundable: z.boolean().default(false),
  })
  .superRefine((d, ctx) => {
    const has = [d.percent !== undefined, d.fixed_cents !== undefined].filter(Boolean).length;
    if (has !== 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'deposit needs exactly one of "percent" or "fixed_cents"' });
    }
    if (d.fixed_cents !== undefined && d.min_cents !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '"min_cents" only applies to a percentage deposit' });
    }
  });

const PackageSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  pricing: PricingSchema,
  deposit: DepositSchema.optional(),
  // The price and deposit here are not the venue's confirmed figures yet (a
  // TODO(verify) that has to be a number for the flow to work end to end).
  // Set it and the admin marks every place that money appears, so nobody
  // quotes a placeholder to a customer or believes it in a demo.
  price_placeholder: z.boolean().default(false),
  // A package the venue is not currently selling (e.g. a seasonal deal that is
  // off). Defaults true so every existing venue is unchanged. When false the
  // engine refuses to offer or book it (see isSlotOfferable) but still serves it
  // in public config, flagged, so a site can show it greyed-out rather than
  // vanishing. Import bypasses the offer check, so historical rows still load.
  available: z.boolean().default(true),
  // Optional advisory minimum age for the whole party (e.g. a 15+ course).
  // Carried through to public config for the venue app to warn on; the engine
  // does not hard-block on it (the age of a guest isn't part of a booking), so
  // enforcement is the venue UI's job. A hard block would need an age captured
  // per booking — out of scope until a venue actually needs it.
  min_age: z.number().int().positive().optional(),
  guests: z.object({
    min: z.number().int().positive(),
    max: z.number().int().positive(),
    children_input: z.enum(['stepper', 'text']),
  }),
  duration_min: z.number().int().positive(),
  buffer_before_min: z.number().int().nonnegative(),
  buffer_after_min: z.number().int().nonnegative(),
  consumes: z.array(ConsumesSchema).min(1),
  availability: AvailabilitySchema,
  requires_food_choice: z.boolean(),
  addons: z.array(z.string()), // addon keys, cross-checked below
});

const AddonVariantSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  price_delta_cents: z.number().int(),
  dietary: z.array(z.string()),
});

const AddonSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  unit_price_cents: z.number().int().nonnegative(),
  charge_at: z.enum(['checkout', 'arrival']),
  selection: z.enum(['single', 'split_across_variants']),
  variants: z.array(AddonVariantSchema).min(1),
});

const RefundRuleSchema = z.object({
  hours_before: z.number().int().nonnegative(),
  percent: z.number().int().min(0).max(100),
});

const VenueConfigSchema = z
  .object({
    venue: z.object({
      slug: z.string().regex(/^[a-z][a-z0-9_-]*$/, 'slug must be lowercase, starting with a letter'),
      name: z.string().min(1),
      timezone: z.string().min(1),
      currency: z.literal('NZD'),
      locale: z.string().min(1),
      domains: z.array(todoOr(z.string().min(1))),
      contact: z.object({ email: todoOr(z.string().email()), phone: todoOr(z.string().min(1)) }),
    }),
    tax: z.object({
      gst_registered: z.boolean(),
      rate: z.number().min(0).max(1),
      prices_include_tax: z.boolean(),
      number: z.string().nullable(),
    }),
    resources: z.array(ResourceSchema).min(1),
    packages: z.array(PackageSchema).min(1),
    addons: z.array(AddonSchema),
    payments: z.object({
      options: z.array(z.enum(['full', 'afterpay', 'deposit'])).min(1),
      hold_minutes: z.number().int().positive(),
      processing_extension_minutes: z.number().int().positive(),
    }),
    policies: z.object({
      customer_edit_cutoff_hours: z.number().int().nonnegative(),
      max_concurrent_holds_per_customer: z.number().int().positive(),
      refund: z.array(RefundRuleSchema).min(1),
    }),
    notifications: z.object({
      sms: z.object({ enabled: z.boolean() }),
      email: z.object({ enabled: z.boolean() }),
      reminder_hours_before: z.array(z.number().int().positive()),
      templates: todoOr(TemplatesSchema),
    }),
    // Customer-facing design is venue-owned and not part of core (DECISIONS D11.1);
    // `theme` is kept as an optional, ignored label so older venue files still validate.
    theme: z.string().min(1).optional(),
    // The only branding the shared admin UI uses.
    branding: z.object({
      logo_url: z.string().max(500).regex(/^(https:\/\/|\/)[^\s"'<>]*$/, 'logo_url must be an https URL or a site-relative path').optional(),
      accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'accent_color must be a #rrggbb hex colour').optional(),
    }).strict().optional(),
    // Plain-English list of unresolved TODO(verify) items for this venue
    // (missing real prices, policy wording, etc. per D0.1 — never invented).
    // Not read by any engine code; documentation only, kept in-schema so it
    // doesn't trip the .strict() unknown-key rejection.
    todo: z.array(z.string()).optional(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    const resourceKeys = new Set(cfg.resources.map((r) => r.key));
    if (resourceKeys.size !== cfg.resources.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'resources[].key must be unique' });
    }
    const addonKeys = new Set(cfg.addons.map((a) => a.key));
    if (addonKeys.size !== cfg.addons.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'addons[].key must be unique' });
    }
    const packageKeys = new Set(cfg.packages.map((p) => p.key));
    if (packageKeys.size !== cfg.packages.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'packages[].key must be unique' });
    }

    cfg.packages.forEach((pkg, pi) => {
      if (pkg.guests.min > pkg.guests.max) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['packages', pi, 'guests'], message: 'guests.min must be <= guests.max' });
      }
      pkg.consumes.forEach((c, ci) => {
        if (c.resource !== '*' && !resourceKeys.has(c.resource)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['packages', pi, 'consumes', ci, 'resource'], message: `unknown resource key "${c.resource}"` });
        }
      });
      pkg.addons.forEach((addonKey, ai) => {
        if (!addonKeys.has(addonKey)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['packages', pi, 'addons', ai], message: `unknown addon key "${addonKey}"` });
        }
      });
      if (pkg.pricing.model === 'ticket_tiers') {
        checkTicketTiers(pkg.pricing, ctx, ['packages', pi, 'pricing']);
      }
      // A deposit the venue has not enabled would silently charge the full
      // amount, so refuse the combination at boot rather than at checkout.
      if (pkg.deposit && !cfg.payments.options.includes('deposit')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['packages', pi, 'deposit'],
          message: `package "${pkg.key}" takes a deposit, so payments.options must include "deposit"`,
        });
      }
    });

    // Refund policy must be sorted descending by hours_before and bottom out at 0
    // (a catch-all for "cancelling right up to / after start"), since cancelBooking
    // picks the first matching rule by hours-before-start.
    const refund = cfg.policies.refund;
    const sorted = [...refund].every((r, i) => i === 0 || refund[i - 1].hours_before >= r.hours_before);
    if (!sorted) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['policies', 'refund'], message: 'refund rules must be sorted by descending hours_before' });
    }
    if (refund[refund.length - 1]?.hours_before !== 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['policies', 'refund'], message: 'refund rules must include a catch-all entry with hours_before: 0' });
    }

    // "deposit" was schema-reserved and refused at boot until deposits were
    // built (DECISIONS D11.3). Enabling it alone does nothing: a deposit is
    // only taken for a package that declares one, so an enabled-but-unused
    // option is a mistake worth naming rather than a silent no-op.
    if (cfg.payments.options.includes('deposit') && !cfg.packages.some((p) => p.deposit)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payments', 'options'],
        message: '"deposit" is enabled but no package declares a deposit — add one, or remove the option',
      });
    }

    checkAllTemplateMergeFields(cfg.notifications.templates, ctx);
  });

export function validateVenueConfig(rawConfig) {
  return VenueConfigSchema.parse(rawConfig);
}

// Stable hash of the parsed (not raw) config: sorted-key JSON, sha256 hex.
// Used so a booking's pricing_snapshot can be tied to the exact config that
// priced it, without existing bookings changing when config changes later.
export function computeConfigHash(parsedConfig) {
  const canonical = JSON.stringify(sortKeysDeep(parsedConfig));
  return createHash('sha256').update(canonical).digest('hex');
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        acc[key] = sortKeysDeep(value[key]);
        return acc;
      }, {});
  }
  return value;
}

export function loadVenueConfig(slug, { baseDir = path.join(process.cwd(), 'venues') } = {}) {
  const filePath = path.join(baseDir, slug, 'venue.json');
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read venue config at ${filePath}: ${err.message}`);
  }
  let parsedJson;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
  let config;
  try {
    config = validateVenueConfig(parsedJson);
  } catch (err) {
    throw new Error(`Invalid venue config at ${filePath}:\n${formatZodError(err)}`);
  }
  const configHash = computeConfigHash(config);
  return { config, configHash, filePath };
}

// --- Environment config -----------------------------------------------------

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    VENUE_SLUG: z.string().regex(/^[a-z][a-z0-9_-]*$/),
    DATABASE_URL: z.string().min(1).startsWith('postgres://'),
    MIGRATE_DATABASE_URL: z.string().min(1).startsWith('postgres://').optional(),
    APP_DB_PASSWORD: z.string().min(1).optional(),
    TEST_DATABASE_URL: z.string().min(1).startsWith('postgres://').optional(),
    TEST_MIGRATE_DATABASE_URL: z.string().min(1).startsWith('postgres://').optional(),

    AUTH_ADAPTER: z.enum(['firebase', 'dev']).default('dev'),
    FIREBASE_PROJECT_ID: z.string().min(1).optional(),
    FIREBASE_CLIENT_EMAIL: z.string().min(1).optional(),
    FIREBASE_PRIVATE_KEY: z.string().min(1).optional(),
    FIREBASE_WEB_CONFIG: z.string().min(1).optional(), // public web SDK config (JSON); not a secret

    PAYMENTS_ADAPTER: z.enum(['stripe', 'fake']).default('fake'),
    STRIPE_SECRET_KEY: z.string().min(1).optional(),
    STRIPE_PUBLISHABLE_KEY: z.string().min(1).optional(),
    STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),

    NOTIFY_ADAPTER: z.enum(['live', 'fake']).default('fake'),
    TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
    TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
    TWILIO_FROM_NUMBER: z.string().min(1).optional(),
    TWILIO_AUTH_TOKEN_FOR_CALLBACKS: z.string().min(1).optional(),

    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().positive().optional(),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    SMTP_FROM: z.string().min(1).optional(),

    // Rate-limit tier overrides (defaults live in core/api/middleware/rate-limit.js)
    ...Object.fromEntries(['GLOBAL', 'AUTH', 'HOLD', 'PAYMENT', 'ADMIN', 'PASSWORD_RESET'].flatMap((t) => [
      [`RATE_LIMIT_${t}_LIMIT`, z.coerce.number().int().positive().optional()],
      [`RATE_LIMIT_${t}_WINDOW_SEC`, z.coerce.number().int().positive().optional()],
    ])),

    BOT_CHECK: z.enum(['off', 'turnstile']).default('off'),
    TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
    TURNSTILE_VERIFY_URL: z.string().url().optional(),

    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    READY_ALLOWLIST_IPS: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    // Hard rule 6 + the dev-auth-refuses-production-boot test: the dev auth
    // adapter is a login bypass for local/test use only.
    if (env.NODE_ENV === 'production' && env.AUTH_ADAPTER === 'dev') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['AUTH_ADAPTER'], message: 'AUTH_ADAPTER=dev is not allowed when NODE_ENV=production' });
    }
    if (env.AUTH_ADAPTER === 'firebase') {
      for (const key of ['FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY']) {
        if (!env[key]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required when AUTH_ADAPTER=firebase` });
        }
      }
    }
    // Mirrors the AUTH_ADAPTER=dev guard: the fake payment adapter never
    // talks to a real bank, so it must never be reachable from production
    // (BUILD.md section 0: "Never use real credentials ... or the built-in
    // fake", implying the fake is a local/test-only substitute for Stripe).
    if (env.NODE_ENV === 'production' && env.PAYMENTS_ADAPTER === 'fake') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['PAYMENTS_ADAPTER'], message: 'PAYMENTS_ADAPTER=fake is not allowed when NODE_ENV=production' });
    }
    if (env.PAYMENTS_ADAPTER === 'stripe') {
      for (const key of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']) {
        if (!env[key]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required when PAYMENTS_ADAPTER=stripe` });
        }
      }
    }
    // Same pattern again: the fake notify adapter only logs, it never
    // actually texts or emails anyone, so it must never be reachable from
    // production either.
    if (env.NODE_ENV === 'production' && env.NOTIFY_ADAPTER === 'fake') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['NOTIFY_ADAPTER'], message: 'NOTIFY_ADAPTER=fake is not allowed when NODE_ENV=production' });
    }
    if (env.NOTIFY_ADAPTER === 'live') {
      for (const key of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'SMTP_HOST', 'SMTP_FROM']) {
        if (!env[key]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required when NOTIFY_ADAPTER=live` });
        }
      }
    }
  });

// Throws with a message listing only the names of the invalid/missing
// variables — never their values — per BUILD.md section 10 ("Secrets ...
// validated at boot with a clear error listing missing variable names (never values)").
export function loadEnv(rawEnv = process.env) {
  // Empty string is this project's ".env convention" for "intentionally
  // unset, use the fake/dev adapter" (see .env.example). Treat it the same
  // as the variable being absent, so optional fields don't fail min(1).
  const cleaned = {};
  for (const [key, value] of Object.entries(rawEnv)) {
    if (value !== '') cleaned[key] = value;
  }
  const result = EnvSchema.safeParse(cleaned);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${formatZodError(result.error)}`);
  }
  return result.data;
}

function formatZodError(zodError) {
  return zodError.issues.map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`).join('\n');
}

export { VenueConfigSchema, EnvSchema };
