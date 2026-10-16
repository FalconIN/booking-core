// The one pricing function (BUILD.md 8.1): used by quotes, checkout, edit,
// admin and import. The client never computes a price that matters — this
// is always re-run server-side from config and the result is what gets
// stored as the booking's pricing_snapshot.
//
// Rounding rule (extends core/lib/money.js's "round once per line"): each
// line total is rounded once (via multiplyCents). Tax is rounded once, as a
// single computation over the checkout-charged subtotal — never per line —
// so summing already-rounded lines and then taxing the sum can't drift from
// taxing-then-summing.
//
// Tax model (a judgment call BUILD.md §7 doesn't spell out — see
// DECISIONS.md D3.8): GST applies only to the checkout-charged portion of a
// booking. "Collect on arrival" lines are shown at face value with no tax
// extracted/added here — the venue handles that physically at the point of
// collection, out of scope for the online quote.

import { addCents, multiplyCents, gstComponentFromInclusive, gstComponentFromExclusive } from '../../lib/money.js';
import { badRequest } from '../../lib/errors.js';

function basePackagePrice(pkg, guests) {
  const { pricing } = pkg;
  let base;
  if (pricing.model === 'flat') {
    base = pricing.flat_cents;
  } else if (pricing.model === 'per_guest') {
    base = multiplyCents(pricing.per_guest_cents, guests.total);
  } else if (pricing.model === 'per_child_plus_adult') {
    base = addCents(multiplyCents(pricing.adult_cents, guests.adults), multiplyCents(pricing.child_cents, guests.children));
  } else {
    throw badRequest(`unknown pricing model "${pricing.model}"`);
  }
  if (pricing.minimum_total_cents !== undefined && base < pricing.minimum_total_cents) {
    base = pricing.minimum_total_cents;
  }
  return base;
}

function validateGuests(pkg, guestsInput) {
  const adults = guestsInput?.adults;
  const children = guestsInput?.children ?? 0;
  if (!Number.isInteger(adults) || adults < 0) throw badRequest('guests.adults must be a non-negative integer');
  if (!Number.isInteger(children) || children < 0) throw badRequest('guests.children must be a non-negative integer');
  const total = adults + children;
  if (total < pkg.guests.min || total > pkg.guests.max) {
    throw badRequest(`guest count ${total} is outside package limits (${pkg.guests.min}-${pkg.guests.max})`);
  }
  return { adults, children, total };
}

function priceAddonSelections(config, pkg, addonSelections) {
  const lines = [];
  const allowedAddonKeys = new Set(pkg.addons);

  for (const selection of addonSelections ?? []) {
    const addon = config.addons.find((a) => a.key === selection.addonKey);
    if (!addon) throw badRequest(`unknown addon key "${selection.addonKey}"`);
    if (!allowedAddonKeys.has(addon.key)) throw badRequest(`addon "${addon.key}" is not offered with package "${pkg.key}"`);

    const variantEntries = selection.variants ?? [];
    if (variantEntries.length === 0) throw badRequest(`addon "${addon.key}" selection must include at least one variant line`);

    if (addon.selection === 'single' && variantEntries.length !== 1) {
      throw badRequest(`addon "${addon.key}" uses single selection — exactly one variant line is allowed`);
    }

    const sumQuantity = variantEntries.reduce((sum, v) => sum + v.quantity, 0);
    if (addon.selection === 'split_across_variants') {
      const target = selection.selectionQuantity ?? sumQuantity;
      if (sumQuantity !== target) {
        throw badRequest(`addon "${addon.key}" split selection must sum exactly to ${target}, got ${sumQuantity}`);
      }
    }

    for (const variantLine of variantEntries) {
      if (!Number.isInteger(variantLine.quantity) || variantLine.quantity <= 0) {
        throw badRequest(`addon "${addon.key}" variant quantity must be a positive integer`);
      }
      const variant = addon.variants.find((v) => v.key === variantLine.variantKey);
      if (!variant) throw badRequest(`unknown variant "${variantLine.variantKey}" for addon "${addon.key}"`);

      const unitPriceCents = addon.unit_price_cents + variant.price_delta_cents;
      if (unitPriceCents < 0) {
        throw badRequest(`addon "${addon.key}" variant "${variant.key}" resolves to a negative unit price`);
      }
      lines.push({
        kind: 'addon',
        key: addon.key,
        variantKey: variant.key,
        quantity: variantLine.quantity,
        unit_price_cents: unitPriceCents,
        line_total_cents: multiplyCents(unitPriceCents, variantLine.quantity),
        charge_at: addon.charge_at,
      });
    }
  }
  return lines;
}

// selection: { packageKey, guests: { adults, children }, addons?: [{ addonKey, selectionQuantity?, variants: [{ variantKey, quantity }] }] }
export function price(config, selection) {
  const pkg = config.packages.find((p) => p.key === selection.packageKey);
  if (!pkg) throw badRequest(`unknown package key "${selection.packageKey}"`);

  const guests = validateGuests(pkg, selection.guests);

  const packageBaseCents = basePackagePrice(pkg, guests);
  const packageLine = {
    kind: 'package',
    key: pkg.key,
    variantKey: null,
    quantity: 1,
    unit_price_cents: packageBaseCents,
    line_total_cents: packageBaseCents,
    charge_at: 'checkout', // the package base price is always part of the online total
  };

  const addonLines = priceAddonSelections(config, pkg, selection.addons);
  const lines = [packageLine, ...addonLines];

  const checkoutLines = lines.filter((l) => l.charge_at !== 'arrival');
  const arrivalLines = lines.filter((l) => l.charge_at === 'arrival');
  const checkoutSubtotalCents = addCents(...checkoutLines.map((l) => l.line_total_cents));
  const collectOnArrivalCents = addCents(...arrivalLines.map((l) => l.line_total_cents));

  const { gst_registered, rate, prices_include_tax } = config.tax;
  let taxCents = 0;
  let chargeNowCents = checkoutSubtotalCents;
  if (gst_registered) {
    if (prices_include_tax) {
      taxCents = gstComponentFromInclusive(checkoutSubtotalCents, rate);
      // chargeNowCents already includes tax.
    } else {
      taxCents = gstComponentFromExclusive(checkoutSubtotalCents, rate);
      chargeNowCents = addCents(checkoutSubtotalCents, taxCents);
    }
  }

  const subtotalCents = addCents(checkoutSubtotalCents, collectOnArrivalCents);
  const totalCents = prices_include_tax ? subtotalCents : addCents(subtotalCents, taxCents);

  return {
    lines,
    guests,
    subtotal_cents: subtotalCents,
    tax_cents: taxCents,
    total_cents: totalCents,
    charge_now_cents: chargeNowCents,
    collect_on_arrival_cents: collectOnArrivalCents,
  };
}
