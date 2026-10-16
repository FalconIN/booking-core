import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { addCents, subtractCents, multiplyCents, allocateCents, gstComponentFromInclusive, gstComponentFromExclusive, formatNZD, isCents } from '../../core/lib/money.js';

describe('money.js (integer cents only)', () => {
  test('isCents rejects floats and non-integers', () => {
    assert.equal(isCents(100), true);
    assert.equal(isCents(100.5), false);
    assert.equal(isCents('100'), false);
  });

  test('addCents/subtractCents/multiplyCents reject non-integer input', () => {
    assert.throws(() => addCents(100, 1.5));
    assert.throws(() => subtractCents(100.1, 1));
    assert.throws(() => multiplyCents(100, 1.5));
  });

  test('multiplyCents', () => {
    assert.equal(multiplyCents(350, 3), 1050);
    assert.equal(multiplyCents(100, 0), 0);
  });

  test('allocateCents splits exactly, remainder to the front', () => {
    const shares = allocateCents(1000, 3);
    assert.deepEqual(shares, [334, 333, 333]);
    assert.equal(shares.reduce((a, b) => a + b, 0), 1000);
  });

  test('allocateCents with no remainder', () => {
    assert.deepEqual(allocateCents(900, 3), [300, 300, 300]);
  });

  test('gstComponentFromInclusive: $115 inclusive at 15% has $15 GST', () => {
    assert.equal(gstComponentFromInclusive(11500, 0.15), 1500);
  });

  test('gstComponentFromExclusive: $100 exclusive at 15% adds $15 GST', () => {
    assert.equal(gstComponentFromExclusive(10000, 0.15), 1500);
  });

  test('formatNZD', () => {
    assert.equal(formatNZD(289900), '$2,899.00');
    assert.equal(formatNZD(5), '$0.05');
    assert.equal(formatNZD(0), '$0.00');
  });
});
