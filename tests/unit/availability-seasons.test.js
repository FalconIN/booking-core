// Date-ranged (seasonal) availability overrides, core feature 8.2: a venue
// whose hours differ in school holidays or over Christmas can say so, instead
// of the weekday-only rules that were all core understood before.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { listSlotsForWeekday, isSlotOfferable } from '../../core/modules/catalogue/availability.js';
import { validateVenueConfig } from '../../core/lib/config.js';
import { createTimeService } from '../../core/lib/time.js';

const time = createTimeService('Pacific/Auckland');

// Term time: Mon 10-12, Tue/Wed closed, Thu-Sun 10-14.
// Peak (a holiday range): Mon-Tue 10-12, Wed-Sun 10-14 — so Tue and Wed open.
const venue = (overrides) =>
  validateVenueConfig({
    venue: { slug: 'seasontest', name: 'Season Test', timezone: 'Pacific/Auckland', currency: 'NZD', locale: 'en-NZ', domains: ['TODO'], contact: { email: 'TODO', phone: 'TODO' } },
    tax: { gst_registered: false, rate: 0.15, prices_include_tax: true, number: null },
    resources: [{ key: 'course', name: 'Course', kind: 'space', capacity: 10, exclusive: false }],
    packages: [
      {
        key: 'round',
        name: 'Round',
        pricing: { model: 'per_guest', per_guest_cents: 1000 },
        guests: { min: 1, max: 10, children_input: 'stepper' },
        duration_min: 60,
        buffer_before_min: 0,
        buffer_after_min: 0,
        consumes: [{ resource: 'course', units: 1 }],
        availability: {
          days: ['mon', 'thu', 'fri', 'sat', 'sun'],
          windows: [{ from: '10:00', to: '14:00' }],
          slot_interval_min: 60,
          lead_time_hours: 0,
          max_advance_days: 1000,
          overrides,
        },
        requires_food_choice: false,
        addons: [],
      },
    ],
    addons: [],
    payments: { options: ['full'], hold_minutes: 15, processing_extension_minutes: 10 },
    policies: { customer_edit_cutoff_hours: 48, max_concurrent_holds_per_customer: 5, refund: [{ hours_before: 0, percent: 100 }] },
    notifications: { sms: { enabled: false }, email: { enabled: false }, reminder_hours_before: [24], templates: 'TODO' },
  });

const SEASONAL = [
  // Term-time shape: Monday is a short day.
  { days: ['mon'], windows: [{ from: '10:00', to: '12:00' }], slot_interval_min: 60 },
  // Holidays: Mon AND Tue are short days; Wed-Sun are full days.
  { days: ['mon', 'tue'], season: 'holidays', from: '2028-07-01', to: '2028-07-14', windows: [{ from: '10:00', to: '12:00' }], slot_interval_min: 60 },
  { days: ['wed', 'thu', 'fri', 'sat', 'sun'], season: 'holidays', from: '2028-07-01', to: '2028-07-14', windows: [{ from: '10:00', to: '14:00' }], slot_interval_min: 60 },
];

const cfg = venue(SEASONAL);
const slotsOn = (date) => listSlotsForWeekday(cfg, 'round', time.localWeekday(date), date);

// 2028-06-26 is a Monday in term time; 2028-07-03 a Monday inside the range.
describe('a season changes the hours for the dates it covers', () => {
  test('outside the range, the plain weekday override still applies', () => {
    assert.equal(time.localWeekday('2028-06-26'), 'mon');
    assert.deepEqual(slotsOn('2028-06-26'), ['10:00', '11:00'], 'short Monday');
  });

  test('inside the range, the season wins over the weekday override', () => {
    assert.equal(time.localWeekday('2028-07-03'), 'mon');
    assert.deepEqual(slotsOn('2028-07-03'), ['10:00', '11:00'], 'still a short Monday in the holidays');
  });

  test('a season can OPEN a weekday the base rule never offers', () => {
    assert.equal(time.localWeekday('2028-06-27'), 'tue');
    assert.deepEqual(slotsOn('2028-06-27'), [], 'Tuesday is closed in term time');
    assert.deepEqual(slotsOn('2028-07-04'), ['10:00', '11:00'], 'but open in the holidays');
  });

  test('a season can lengthen a day', () => {
    assert.equal(time.localWeekday('2028-06-28'), 'wed');
    assert.deepEqual(slotsOn('2028-06-28'), [], 'Wednesday closed in term time');
    assert.deepEqual(slotsOn('2028-07-05'), ['10:00', '11:00', '12:00', '13:00'], 'full day in the holidays');
  });

  test('the range is inclusive at both ends, and the day after is term time again', () => {
    assert.deepEqual(slotsOn('2028-07-01'), ['10:00', '11:00', '12:00', '13:00'], 'first day (a Saturday)');
    assert.deepEqual(slotsOn('2028-07-14'), ['10:00', '11:00', '12:00', '13:00'], 'last day (a Friday)');
    assert.equal(time.localWeekday('2028-07-18'), 'tue');
    assert.deepEqual(slotsOn('2028-07-18'), [], 'Tuesday shut again once the season ends');
  });

  test('isSlotOfferable agrees with the slot list', () => {
    const offer = (localDate, localStart) => isSlotOfferable({ config: cfg, packageKey: 'round', localDate, localStart, time });
    assert.equal(offer('2028-07-04', '10:00'), true, 'holiday Tuesday is offered');
    assert.equal(offer('2028-06-27', '10:00'), false, 'term-time Tuesday is not');
    assert.equal(offer('2028-07-05', '13:00'), true, 'holiday Wednesday runs late');
    assert.equal(offer('2028-06-26', '13:00'), false, 'term-time Monday does not');
  });
});

describe('venues without seasons are completely unaffected', () => {
  const plain = venue([{ days: ['mon'], windows: [{ from: '10:00', to: '12:00' }], slot_interval_min: 60 }]);
  const noOverrides = venue(undefined);

  test('weekday overrides behave exactly as before', () => {
    assert.deepEqual(listSlotsForWeekday(plain, 'round', 'mon'), ['10:00', '11:00']);
    assert.deepEqual(listSlotsForWeekday(plain, 'round', 'thu'), ['10:00', '11:00', '12:00', '13:00']);
    assert.deepEqual(listSlotsForWeekday(plain, 'round', 'tue'), []);
  });

  test('the base rule still applies with no overrides at all', () => {
    assert.deepEqual(listSlotsForWeekday(noOverrides, 'round', 'sat'), ['10:00', '11:00', '12:00', '13:00']);
  });

  test('omitting localDate keeps the old call signature working', () => {
    // Seasons are simply ignored without a date, so existing callers are safe.
    assert.deepEqual(listSlotsForWeekday(cfg, 'round', 'tue'), [], 'no date: the season cannot apply');
  });
});

describe('config refuses a nonsensical season', () => {
  test('"from" without "to" is rejected', () => {
    assert.throws(() => venue([{ days: ['mon'], from: '2028-07-01', windows: [{ from: '10:00', to: '12:00' }], slot_interval_min: 60 }]), /needs both/i);
  });

  test('a range that ends before it starts is rejected', () => {
    assert.throws(
      () => venue([{ days: ['mon'], from: '2028-07-14', to: '2028-07-01', windows: [{ from: '10:00', to: '12:00' }], slot_interval_min: 60 }]),
      /ends before it starts/i
    );
  });
});
