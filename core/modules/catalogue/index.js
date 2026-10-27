// Catalogue module: reads and exposes validated config only. Never touches
// the database — no bookings, no writes (ARCHITECTURE.md module map).

import { price } from './price.js';
import { isSlotOfferable, listSlotsForWeekday } from './availability.js';

export function getPackage(config, key) {
  return config.packages.find((p) => p.key === key) ?? null;
}

export function getAddon(config, key) {
  return config.addons.find((a) => a.key === key) ?? null;
}

// What the customer-facing site/app is allowed to see. Strips internal
// capacity mechanics (resources/consumes — not meaningful to a customer and
// not needed to render package cards or a quote), notification template
// bodies, and the documentation-only `todo` list.
export function getPublicConfig(config) {
  return {
    venue: config.venue,
    tax: config.tax,
    packages: config.packages.map(({ key, name, pricing, guests, duration_min, buffer_before_min, buffer_after_min, availability, requires_food_choice, addons, available, min_age }) => ({
      key,
      name,
      pricing,
      guests,
      duration_min,
      buffer_before_min,
      buffer_after_min,
      availability,
      requires_food_choice,
      addons,
      // Let a customer site render a switched-off package greyed-out and warn on
      // an age limit. Default-safe: existing venues get available:true (so it is
      // always present) and no min_age (omitted from the JSON).
      available,
      min_age,
    })),
    addons: config.addons,
    payments: config.payments,
    policies: config.policies,
    notifications: { sms: config.notifications.sms, email: config.notifications.email, reminder_hours_before: config.notifications.reminder_hours_before },
    branding: config.branding ?? null,
  };
}

export { price, isSlotOfferable, listSlotsForWeekday };
