// All money is integer cents (NZD). Nothing here ever touches a float for an
// amount. Rounding rule: round once per line item, half-up, at the point a
// fractional cent is unavoidable (e.g. splitting a total across quantity).
// Never round intermediate subtotals before they're summed.

export function isCents(value) {
  return Number.isInteger(value) && Number.isSafeInteger(value);
}

function assertCents(value, label = 'amount') {
  if (!isCents(value)) {
    throw new TypeError(`${label} must be an integer number of cents, got ${String(value)}`);
  }
  return value;
}

export function addCents(...amounts) {
  return amounts.reduce((sum, a) => sum + assertCents(a), 0);
}

export function subtractCents(a, b) {
  assertCents(a);
  assertCents(b);
  return a - b;
}

export function multiplyCents(amountCents, quantity) {
  assertCents(amountCents);
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new TypeError(`quantity must be a non-negative integer, got ${String(quantity)}`);
  }
  return roundHalfUp(amountCents * quantity);
}

// Round-half-up to the nearest integer cent. JS Math.round already rounds
// half-up for positive numbers; money is never negative here by contract
// (callers enforce CHECK (>= 0) at the DB boundary), so this is safe.
export function roundHalfUp(value) {
  return Math.round(value);
}

// Splits totalCents into `count` integer-cent shares that sum exactly back to
// totalCents, distributing the remainder cent-by-cent to the first shares.
// Used for per-guest or per-unit allocations that must reconcile exactly.
export function allocateCents(totalCents, count) {
  assertCents(totalCents);
  if (!Number.isInteger(count) || count <= 0) {
    throw new TypeError(`count must be a positive integer, got ${String(count)}`);
  }
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  const shares = new Array(count).fill(base);
  for (let i = 0; i < remainder; i++) {
    shares[i] += 1;
  }
  return shares;
}

// Computes a GST component from a tax-inclusive total: gst = total - total/(1+rate).
// Rounded once, half-up, as the final step.
export function gstComponentFromInclusive(totalCents, rate) {
  assertCents(totalCents);
  if (typeof rate !== 'number' || rate < 0 || rate >= 1) {
    throw new TypeError(`rate must be a number in [0, 1), got ${String(rate)}`);
  }
  const exclusive = totalCents / (1 + rate);
  return roundHalfUp(totalCents - exclusive);
}

// Computes the GST to add on top of a tax-exclusive amount.
export function gstComponentFromExclusive(exclusiveCents, rate) {
  assertCents(exclusiveCents);
  if (typeof rate !== 'number' || rate < 0) {
    throw new TypeError(`rate must be a non-negative number, got ${String(rate)}`);
  }
  return roundHalfUp(exclusiveCents * rate);
}

export function formatNZD(cents) {
  assertCents(cents);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const remainderCents = abs % 100;
  return `${sign}$${dollars.toLocaleString('en-NZ')}.${String(remainderCents).padStart(2, '0')}`;
}
