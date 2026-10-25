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

// A short, stable label for which composition of a bundle was bought, e.g.
// "2 adult + 2 kid". It goes in the line so the pricing snapshot records what
// the customer actually chose, not just that they bought "a Family Pass".
const compositionLabel = (composition) =>
  Object.entries(composition)
    .map(([tierKey, count]) => `${count} ${tierKey}`)
    .join(' + ');

// `ticket_tiers`: price the chosen tickets and bundles, and DERIVE the
// adult/child guest split from them. Returns lines plus the derived guests, so
// the rest of the engine (capacity, limits, run sheets) is unchanged.
function priceTicketSelection(pkg, selection) {
  const { tiers, bundles = [] } = pkg.pricing;
  const tierByKey = new Map(tiers.map((t) => [t.key, t]));
  const bundleByKey = new Map(bundles.map((b) => [b.key, b]));

  const ticketEntries = selection.tickets ?? [];
  const bundleEntries = selection.bundles ?? [];
  if (ticketEntries.length === 0 && bundleEntries.length === 0) {
    throw badRequest(`package "${pkg.key}" is priced by ticket type — choose at least one ticket`);
  }

  const lines = [];
  let adults = 0;
  let children = 0;

  const addGuests = (tier, count) => {
    if (tier.counts_as === 'adult') adults += count;
    else children += count;
  };

  for (const entry of ticketEntries) {
    const tier = tierByKey.get(entry.tierKey);
    if (!tier) throw badRequest(`unknown ticket tier "${entry.tierKey}" for package "${pkg.key}"`);
    if (!Number.isInteger(entry.quantity) || entry.quantity <= 0) {
      throw badRequest(`ticket "${entry.tierKey}" quantity must be a positive integer`);
    }
    addGuests(tier, entry.quantity);
    lines.push({
      kind: 'ticket',
      key: tier.key,
      variantKey: null,
      quantity: entry.quantity,
      unit_price_cents: tier.price_cents,
      line_total_cents: multiplyCents(tier.price_cents, entry.quantity),
      charge_at: 'checkout',
    });
  }

  for (const entry of bundleEntries) {
    const bundle = bundleByKey.get(entry.bundleKey);
    if (!bundle) throw badRequest(`unknown ticket bundle "${entry.bundleKey}" for package "${pkg.key}"`);
    if (!Number.isInteger(entry.quantity) || entry.quantity <= 0) {
      throw badRequest(`bundle "${entry.bundleKey}" quantity must be a positive integer`);
    }
    const index = entry.compositionIndex ?? 0;
    if (!Number.isInteger(index) || index < 0 || index >= bundle.compositions.length) {
      throw badRequest(`bundle "${bundle.key}" has no composition ${index}`);
    }
    const composition = bundle.compositions[index];
    for (const [tierKey, count] of Object.entries(composition)) {
      // Validated at boot, so the tier always exists here.
      addGuests(tierByKey.get(tierKey), count * entry.quantity);
    }
    lines.push({
      kind: 'ticket',
      key: bundle.key,
      variantKey: compositionLabel(composition),
      // Kept so an edit can rebuild the exact selection from the snapshot:
      // the label is for humans, the index is the identity.
      composition_index: index,
      quantity: entry.quantity,
      unit_price_cents: bundle.price_cents,
      line_total_cents: multiplyCents(bundle.price_cents, entry.quantity),
      charge_at: 'checkout',
    });
  }

  const total = adults + children;
  if (total < pkg.guests.min || total > pkg.guests.max) {
    throw badRequest(`guest count ${total} is outside package limits (${pkg.guests.min}-${pkg.guests.max})`);
  }
  return { lines, guests: { adults, children, total } };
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

// selection: {
//   packageKey,
//   guests: { adults, children },            // every model EXCEPT ticket_tiers
//   tickets?: [{ tierKey, quantity }],       // ticket_tiers only
//   bundles?: [{ bundleKey, compositionIndex?, quantity }], // ticket_tiers only
//   addons?: [{ addonKey, selectionQuantity?, variants: [{ variantKey, quantity }] }],
// }
// For ticket_tiers the guest split is derived from tickets/bundles and any
// client-supplied `guests` is ignored, so the two can never disagree.
export function price(config, selection) {
  const pkg = config.packages.find((p) => p.key === selection.packageKey);
  if (!pkg) throw badRequest(`unknown package key "${selection.packageKey}"`);

  // Ticket-tier packages derive their guest split from the tickets chosen and
  // emit one line per tier/bundle instead of a single package line. Every other
  // model keeps its exact previous behaviour.
  let guests;
  let baseLines;
  if (pkg.pricing.model === 'ticket_tiers') {
    const ticketed = priceTicketSelection(pkg, selection);
    guests = ticketed.guests;
    baseLines = ticketed.lines;
  } else {
    guests = validateGuests(pkg, selection.guests);
    const packageBaseCents = basePackagePrice(pkg, guests);
    baseLines = [
      {
        kind: 'package',
        key: pkg.key,
        variantKey: null,
        quantity: 1,
        unit_price_cents: packageBaseCents,
        line_total_cents: packageBaseCents,
        charge_at: 'checkout', // the package base price is always part of the online total
      },
    ];
  }

  const addonLines = priceAddonSelections(config, pkg, selection.addons);
  const lines = [...baseLines, ...addonLines];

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

  // A deposit changes ONLY what is taken online now. The booking's total, its
  // lines and its tax are unchanged, and the remainder is recorded as owing so
  // the admin and the customer both see the same two numbers.
  const fullChargeNowCents = chargeNowCents;
  let depositCents = null;
  if (pkg.deposit) {
    depositCents = pkg.deposit.fixed_cents ?? Math.round((fullChargeNowCents * pkg.deposit.percent) / 100);
    if (pkg.deposit.min_cents !== undefined) depositCents = Math.max(depositCents, pkg.deposit.min_cents);
    // Never ask for more than the booking is worth.
    depositCents = Math.min(depositCents, fullChargeNowCents);
    chargeNowCents = depositCents;
  }
  const balanceOwingCents = fullChargeNowCents - chargeNowCents;

  return {
    lines,
    guests,
    subtotal_cents: subtotalCents,
    tax_cents: taxCents,
    total_cents: totalCents,
    charge_now_cents: chargeNowCents,
    collect_on_arrival_cents: collectOnArrivalCents,
    // null when the package takes full payment, so existing venues' snapshots
    // keep exactly the shape they had.
    deposit_cents: depositCents,
    deposit_non_refundable: pkg.deposit ? pkg.deposit.non_refundable === true : null,
    balance_owing_cents: balanceOwingCents,
  };
}
