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

const AvailabilityOverrideSchema = z.object({
  days: z.array(z.enum(WEEKDAYS)).min(1),
  windows: z.array(WindowSchema).min(1).optional(),
  explicit_slots: z.array(z.string().regex(TIME_HHMM)).optional(),
  slot_interval_min: z.number().int().positive().optional(),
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

const PricingSchema = z.discriminatedUnion('model', [
  z.object({ model: z.literal('flat'), flat_cents: z.number().int().nonnegative(), minimum_total_cents: z.number().int().nonnegative().optional() }),
  z.object({ model: z.literal('per_guest'), per_guest_cents: z.number().int().nonnegative(), minimum_total_cents: z.number().int().nonnegative().optional() }),
  z.object({
    model: z.literal('per_child_plus_adult'),
    adult_cents: z.number().int().nonnegative(),
    child_cents: z.number().int().nonnegative(),
    minimum_total_cents: z.number().int().nonnegative().optional(),
  }),
]);

const PackageSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  pricing: PricingSchema,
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
    theme: z.string().min(1),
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

    // "deposit" is schema-reserved but unbuilt/disabled in v1 (BUILD.md appendix).
    if (cfg.payments.options.includes('deposit')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['payments', 'options'], message: '"deposit" is reserved in the schema but not implemented in v1 — remove it from payments.options' });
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
