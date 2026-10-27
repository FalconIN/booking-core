import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateVenueConfig, computeConfigHash, loadEnv, loadVenueConfig } from '../../core/lib/config.js';

function validConfig(overrides = {}) {
  return {
    venue: {
      slug: 'testvenue',
      name: 'Test Venue',
      timezone: 'Pacific/Auckland',
      currency: 'NZD',
      locale: 'en-NZ',
      domains: ['TODO'],
      contact: { email: 'TODO', phone: 'TODO' },
    },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: 'main', name: 'Main', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'pkg1',
        name: 'Package One',
        pricing: { model: 'flat', flat_cents: 1000 },
        guests: { min: 1, max: 10, children_input: 'stepper' },
        duration_min: 60,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'main', units: 'all' }],
        availability: { days: ['mon'], windows: [{ from: '09:00', to: '17:00' }], slot_interval_min: 60, lead_time_hours: 24, max_advance_days: 90 },
        requires_food_choice: false,
        addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: {
      customer_edit_cutoff_hours: 48,
      max_concurrent_holds_per_customer: 2,
      refund: [
        { hours_before: 168, percent: 100 },
        { hours_before: 48, percent: 50 },
        { hours_before: 0, percent: 0 },
      ],
    },
    notifications: { sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24], templates: 'TODO' },
    theme: 'plain',
    ...overrides,
  };
}

describe('venue config schema', () => {
  test('accepts a well-formed config', () => {
    const result = validateVenueConfig(validConfig());
    assert.equal(result.venue.slug, 'testvenue');
  });

  test('rejects unknown top-level keys (.strict())', () => {
    assert.throws(() => validateVenueConfig({ ...validConfig(), unexpectedField: true }));
  });

  test('rejects a package consuming an unknown resource', () => {
    const cfg = validConfig();
    cfg.packages[0].consumes = [{ resource: 'does_not_exist', units: 'all' }];
    assert.throws(() => validateVenueConfig(cfg), /unknown resource key/);
  });

  test('rejects a package referencing an unknown addon', () => {
    const cfg = validConfig();
    cfg.packages[0].addons = ['missing_addon'];
    assert.throws(() => validateVenueConfig(cfg), /unknown addon key/);
  });

  test('accepts "*" as a resource wildcard', () => {
    const cfg = validConfig();
    cfg.packages[0].consumes = [{ resource: '*', units: 'all' }];
    assert.doesNotThrow(() => validateVenueConfig(cfg));
  });

  test('rejects guests.min > guests.max', () => {
    const cfg = validConfig();
    cfg.packages[0].guests = { min: 10, max: 2, children_input: 'stepper' };
    assert.throws(() => validateVenueConfig(cfg), /guests.min must be <= guests.max/);
  });

  test('rejects a refund policy missing the hours_before: 0 catch-all', () => {
    const cfg = validConfig();
    cfg.policies.refund = [{ hours_before: 48, percent: 100 }];
    assert.throws(() => validateVenueConfig(cfg), /catch-all/);
  });

  test('rejects a refund policy not sorted descending', () => {
    const cfg = validConfig();
    cfg.policies.refund = [
      { hours_before: 48, percent: 50 },
      { hours_before: 168, percent: 100 },
      { hours_before: 0, percent: 0 },
    ];
    assert.throws(() => validateVenueConfig(cfg), /sorted/);
  });

  // Deposits were schema-reserved and refused at boot until they were built
  // (DECISIONS D11.3). They are real now, but enabling the option without a
  // package that takes one would quietly charge the full amount, so that
  // combination is still refused.
  test('rejects payments.options containing "deposit" when no package takes one', () => {
    const cfg = validConfig();
    cfg.payments.options = ['full', 'deposit'];
    assert.throws(() => validateVenueConfig(cfg), /no package declares a deposit/);
  });

  test('accepts "deposit" once a package declares one', () => {
    const cfg = validConfig();
    cfg.payments.options = ['full', 'deposit'];
    cfg.packages[0].deposit = { percent: 25, non_refundable: true };
    const parsed = validateVenueConfig(cfg);
    assert.equal(parsed.packages[0].deposit.percent, 25);
    assert.equal(parsed.packages[0].deposit.non_refundable, true);
  });

  test('rejects duplicate resource keys', () => {
    const cfg = validConfig();
    cfg.resources.push({ ...cfg.resources[0] });
    assert.throws(() => validateVenueConfig(cfg), /resources\[\].key must be unique/);
  });

  test('rejects an availability window where "from" is not before "to"', () => {
    const cfg = validConfig();
    cfg.packages[0].availability.windows = [{ from: '17:00', to: '09:00' }];
    assert.throws(() => validateVenueConfig(cfg));
  });

  test('computeConfigHash is stable regardless of key order', () => {
    const a = validConfig();
    const b = JSON.parse(JSON.stringify(a));
    // Re-order a top-level object's keys; hash must not change.
    b.tax = { number: null, rate: 0.15, gst_registered: false, prices_include_tax: true };
    const parsedA = validateVenueConfig(a);
    const parsedB = validateVenueConfig(b);
    assert.equal(computeConfigHash(parsedA), computeConfigHash(parsedB));
  });

  test('computeConfigHash changes when a price changes', () => {
    const a = validateVenueConfig(validConfig());
    const cfgB = validConfig();
    cfgB.packages[0].pricing.flat_cents = 9999;
    const b = validateVenueConfig(cfgB);
    assert.notEqual(computeConfigHash(a), computeConfigHash(b));
  });
});

// Two additive package fields for multi-concept venues (e.g. witching-hour):
// `available` (switch a package off) and `min_age` (advisory age limit). Both
// default-safe so every existing venue validates and behaves identically.
describe('package availability + min_age fields', () => {
  test('available defaults to true when omitted', () => {
    const parsed = validateVenueConfig(validConfig());
    assert.equal(parsed.packages[0].available, true);
  });

  test('accepts available: false', () => {
    const cfg = validConfig();
    cfg.packages[0].available = false;
    assert.equal(validateVenueConfig(cfg).packages[0].available, false);
  });

  test('min_age is absent by default', () => {
    const parsed = validateVenueConfig(validConfig());
    assert.equal(parsed.packages[0].min_age, undefined);
  });

  test('accepts a positive integer min_age', () => {
    const cfg = validConfig();
    cfg.packages[0].min_age = 15;
    assert.equal(validateVenueConfig(cfg).packages[0].min_age, 15);
  });

  test('rejects a zero, negative or fractional min_age', () => {
    for (const bad of [0, -1, 15.5]) {
      const cfg = validConfig();
      cfg.packages[0].min_age = bad;
      assert.throws(() => validateVenueConfig(cfg));
    }
  });

  test('the config hash changes when a package is switched off', () => {
    const a = validateVenueConfig(validConfig());
    const cfgB = validConfig();
    cfgB.packages[0].available = false;
    assert.notEqual(computeConfigHash(a), computeConfigHash(validateVenueConfig(cfgB)));
  });
});

function allTemplates(overrides = {}) {
  const base = { sms: 'Hi {{name}}, your booking {{ref}} is confirmed for {{date}} {{time}}.' };
  return {
    booking_confirmed: base,
    payment_failed: base,
    edited: base,
    moved: base,
    cancelled: base,
    refunded: base,
    reminder: base,
    late_payment_auto_refund: base,
    ...overrides,
  };
}

describe('notifications.templates (bug: unknown merge fields fail validation at boot)', () => {
  test('"TODO" is still accepted (D0.1 placeholder escape hatch)', () => {
    assert.doesNotThrow(() => validateVenueConfig(validConfig()));
  });

  test('accepts a full, valid template set using only whitelisted merge fields', () => {
    const cfg = validConfig({ notifications: { sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24], templates: allTemplates() } });
    assert.doesNotThrow(() => validateVenueConfig(cfg));
  });

  test('accepts an email template alongside or instead of sms', () => {
    const cfg = validConfig({
      notifications: {
        sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24],
        templates: allTemplates({ booking_confirmed: { email: { subject: 'Booking {{ref}} confirmed', body: 'See you {{date}} at {{time}}.' } } }),
      },
    });
    assert.doesNotThrow(() => validateVenueConfig(cfg));
  });

  test('rejects an unknown merge field', () => {
    const cfg = validConfig({
      notifications: {
        sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24],
        templates: allTemplates({ booking_confirmed: { sms: 'Hi {{customer_name}}, confirmed!' } }),
      },
    });
    assert.throws(() => validateVenueConfig(cfg), /unknown merge field.*customer_name/);
  });

  test('rejects an unknown merge field inside an email body too', () => {
    const cfg = validConfig({
      notifications: {
        sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24],
        templates: allTemplates({ refunded: { email: { subject: 'Refund issued', body: 'Your card {{card_last4}} was refunded.' } } }),
      },
    });
    assert.throws(() => validateVenueConfig(cfg), /unknown merge field.*card_last4/);
  });

  test('rejects a template with neither sms nor email', () => {
    const cfg = validConfig({
      notifications: {
        sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24],
        templates: allTemplates({ cancelled: {} }),
      },
    });
    assert.throws(() => validateVenueConfig(cfg));
  });

  test('rejects a templates object missing a required event', () => {
    const templates = allTemplates();
    delete templates.reminder;
    const cfg = validConfig({ notifications: { sms: { enabled: true }, email: { enabled: true }, reminder_hours_before: [24], templates } });
    assert.throws(() => validateVenueConfig(cfg));
  });
});

describe('env config', () => {
  function validEnv(overrides = {}) {
    return {
      NODE_ENV: 'development',
      PORT: '3000',
      VENUE_SLUG: 'wonderworld',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
      AUTH_ADAPTER: 'dev',
      ...overrides,
    };
  }

  test('accepts a minimal valid env', () => {
    const env = loadEnv(validEnv());
    assert.equal(env.PORT, 3000);
  });

  test('treats empty-string optional vars as unset', () => {
    const env = loadEnv(validEnv({ STRIPE_SECRET_KEY: '' }));
    assert.equal(env.STRIPE_SECRET_KEY, undefined);
  });

  test('rejects AUTH_ADAPTER=dev when NODE_ENV=production (dev-auth-refuses-production-boot)', () => {
    assert.throws(() => loadEnv(validEnv({ NODE_ENV: 'production', AUTH_ADAPTER: 'dev' })), /AUTH_ADAPTER=dev is not allowed when NODE_ENV=production/);
  });

  test('allows AUTH_ADAPTER=firebase in production when firebase creds are present', () => {
    const env = loadEnv(
      validEnv({
        NODE_ENV: 'production',
        AUTH_ADAPTER: 'firebase',
        FIREBASE_PROJECT_ID: 'proj',
        FIREBASE_CLIENT_EMAIL: 'a@b.com',
        FIREBASE_PRIVATE_KEY: 'key',
        PAYMENTS_ADAPTER: 'stripe',
        STRIPE_SECRET_KEY: 'sk_test_x',
        STRIPE_WEBHOOK_SECRET: 'whsec_x',
        NOTIFY_ADAPTER: 'live',
        TWILIO_ACCOUNT_SID: 'AC_x',
        TWILIO_AUTH_TOKEN: 'tok_x',
        TWILIO_FROM_NUMBER: '+64211234567',
        SMTP_HOST: 'smtp.example.com',
        SMTP_FROM: 'noreply@example.com',
      })
    );
    assert.equal(env.NODE_ENV, 'production');
  });

  test('rejects PAYMENTS_ADAPTER=fake when NODE_ENV=production (payments-fake-refuses-production-boot)', () => {
    assert.throws(
      () => loadEnv(validEnv({ NODE_ENV: 'production', AUTH_ADAPTER: 'firebase', FIREBASE_PROJECT_ID: 'p', FIREBASE_CLIENT_EMAIL: 'a@b.com', FIREBASE_PRIVATE_KEY: 'k' })),
      /PAYMENTS_ADAPTER=fake is not allowed when NODE_ENV=production/
    );
  });

  test('rejects NOTIFY_ADAPTER=fake when NODE_ENV=production (notify-fake-refuses-production-boot)', () => {
    assert.throws(
      () =>
        loadEnv(
          validEnv({
            NODE_ENV: 'production',
            AUTH_ADAPTER: 'firebase',
            FIREBASE_PROJECT_ID: 'p',
            FIREBASE_CLIENT_EMAIL: 'a@b.com',
            FIREBASE_PRIVATE_KEY: 'k',
            PAYMENTS_ADAPTER: 'stripe',
            STRIPE_SECRET_KEY: 'sk_x',
            STRIPE_WEBHOOK_SECRET: 'whsec_x',
          })
        ),
      /NOTIFY_ADAPTER=fake is not allowed when NODE_ENV=production/
    );
  });

  test('rejects NOTIFY_ADAPTER=live missing Twilio/SMTP creds', () => {
    assert.throws(() => loadEnv(validEnv({ NOTIFY_ADAPTER: 'live' })), /TWILIO_ACCOUNT_SID/);
  });

  test('rejects PAYMENTS_ADAPTER=stripe missing stripe keys', () => {
    assert.throws(() => loadEnv(validEnv({ PAYMENTS_ADAPTER: 'stripe' })), /STRIPE_SECRET_KEY/);
  });

  test('rejects AUTH_ADAPTER=firebase missing firebase creds', () => {
    assert.throws(() => loadEnv(validEnv({ AUTH_ADAPTER: 'firebase' })), /FIREBASE_PROJECT_ID/);
  });

  test('error message never includes a secret value, only variable names', () => {
    try {
      loadEnv(validEnv({ DATABASE_URL: '' }));
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err.message.includes('DATABASE_URL'));
      assert.ok(!err.message.includes('postgres://user:pass'));
    }
  });
});

describe('loadVenueConfig against real venues/ directory', () => {
  test('wonderworld validates', () => {
    const { config, configHash } = loadVenueConfig('wonderworld');
    assert.equal(config.venue.slug, 'wonderworld');
    assert.match(configHash, /^[a-f0-9]{64}$/);
  });

  test('rebound validates', () => {
    const { config } = loadVenueConfig('rebound');
    assert.equal(config.venue.slug, 'rebound');
  });

  test('wellyputt validates and every package defaults to available (new field is backward compatible)', () => {
    const { config } = loadVenueConfig('wellyputt');
    assert.equal(config.venue.slug, 'wellyputt');
    assert.ok(config.packages.length > 0);
    assert.ok(config.packages.every((p) => p.available === true), 'packages with no `available` key default to true');
  });
});
