import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { afterpayEligible, buildDescription } from '../../core/modules/payments/index.js';

function baseConfig(overrides = {}) {
  return {
    venue: { name: 'Wonder World Westgate', currency: 'NZD' },
    payments: { options: ['full', 'afterpay'] },
    ...overrides,
  };
}

describe('afterpayEligible (bug 11: afterpay-offered-only-when-eligible)', () => {
  test('not eligible when afterpay is not enabled in config', () => {
    assert.equal(afterpayEligible(baseConfig({ payments: { options: ['full'] } }), 5000), false);
  });

  test('not eligible below the NZD minimum (1.00 NZD = 100 cents)', () => {
    assert.equal(afterpayEligible(baseConfig(), 99), false);
  });

  test('eligible at the NZD minimum', () => {
    assert.equal(afterpayEligible(baseConfig(), 100), true);
  });

  test('eligible at the NZD maximum (4,000.00 NZD = 400000 cents)', () => {
    assert.equal(afterpayEligible(baseConfig(), 400000), true);
  });

  test('not eligible above the NZD maximum', () => {
    assert.equal(afterpayEligible(baseConfig(), 400001), false);
  });

  test('not eligible for a non-NZD venue currency', () => {
    assert.equal(afterpayEligible(baseConfig({ venue: { name: 'x', currency: 'AUD' } }), 5000), false);
  });
});

describe('buildDescription (bug 5: payment-description-follows-state groundwork)', () => {
  test('formats as "<Venue> <ref>: <package>, <date> <time>, <state>"', () => {
    const config = baseConfig();
    const booking = { ref: 'AB23CD', local_date: '2026-12-25', local_start: '17:00:00', state: 'held', package_key: 'whole_venue_hire' };
    const pkg = { name: 'Whole Venue Hire' };
    assert.equal(buildDescription(config, booking, pkg), 'Wonder World Westgate AB23CD: Whole Venue Hire, 2026-12-25 17:00, held');
  });

  test('reflects whatever state is passed — a confirmed booking never says "held"', () => {
    const config = baseConfig();
    const booking = { ref: 'AB23CD', local_date: '2026-12-25', local_start: '17:00:00', state: 'confirmed', package_key: 'whole_venue_hire' };
    const pkg = { name: 'Whole Venue Hire' };
    assert.match(buildDescription(config, booking, pkg), /, confirmed$/);
  });

  test('handles a Date object for local_date (as returned by pg for a DATE column)', () => {
    const config = baseConfig();
    const booking = { ref: 'AB23CD', local_date: new Date('2026-12-25T00:00:00Z'), local_start: '17:00:00', state: 'held', package_key: 'x' };
    assert.match(buildDescription(config, booking, null), /2026-12-25/);
  });

  test('falls back to the raw package_key if no package object is given', () => {
    const config = baseConfig();
    const booking = { ref: 'AB23CD', local_date: '2026-12-25', local_start: '17:00:00', state: 'held', package_key: 'whole_venue_hire' };
    assert.match(buildDescription(config, booking, null), /whole_venue_hire/);
  });
});
