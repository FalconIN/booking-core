// Template rendering + the fallback copy used when a venue's templates are
// still "TODO" (D0.1: never invent a venue's real voice/wording, but the
// engine still needs *something* functional to send during dev/testing).
// This default copy is deliberately generic/utilitarian, not branded.

const MERGE_FIELD_PATTERN = /\{\{\s*([^}\s]+)\s*\}\}/g;

export function render(str, data) {
  return str.replace(MERGE_FIELD_PATTERN, (_, field) => (field in data ? String(data[field]) : ''));
}

export const DEFAULT_TEMPLATES = {
  booking_confirmed: {
    sms: 'Hi {{name}}, your booking {{ref}} for {{package}} on {{date}} at {{time}} is confirmed. Total {{total}}.',
    email: {
      subject: 'Booking confirmed — {{ref}}',
      body: 'Hi {{name}},\n\nYour booking {{ref}} for {{package}} on {{date}} at {{time}} is confirmed.\nTotal: {{total}}.\n\nManage your booking: {{manage_url}}',
    },
  },
  payment_failed: {
    sms: 'Hi {{name}}, the payment for booking {{ref}} did not go through. Please try again: {{manage_url}}',
    email: {
      subject: 'Payment issue — booking {{ref}}',
      body: 'Hi {{name}},\n\nWe were unable to process payment for booking {{ref}}. Please try again: {{manage_url}}',
    },
  },
  edited: {
    sms: 'Hi {{name}}, your booking {{ref}} has been updated. New total {{total}}.',
    email: { subject: 'Booking {{ref}} updated', body: 'Hi {{name}},\n\nYour booking {{ref}} has been updated for {{date}} at {{time}}. New total: {{total}}.' },
  },
  moved: {
    sms: 'Hi {{name}}, your booking {{ref}} has been moved to {{date}} at {{time}}.',
    email: { subject: 'Booking {{ref}} moved', body: 'Hi {{name}},\n\nYour booking {{ref}} has been moved to {{date}} at {{time}}.' },
  },
  cancelled: {
    sms: 'Hi {{name}}, your booking {{ref}} has been cancelled.',
    email: { subject: 'Booking {{ref}} cancelled', body: 'Hi {{name}},\n\nYour booking {{ref}} has been cancelled.' },
  },
  refunded: {
    sms: 'Hi {{name}}, a refund of {{total}} has been issued for booking {{ref}}.',
    email: { subject: 'Refund issued — booking {{ref}}', body: 'Hi {{name}},\n\nA refund of {{total}} has been issued for booking {{ref}}.' },
  },
  reminder: {
    sms: 'Hi {{name}}, reminder: your booking {{ref}} for {{package}} is on {{date}} at {{time}}.',
    email: { subject: 'Reminder — booking {{ref}}', body: 'Hi {{name}},\n\nJust a reminder: your booking {{ref}} for {{package}} is on {{date}} at {{time}}.' },
  },
  late_payment_auto_refund: {
    sms: 'Hi {{name}}, your payment for booking {{ref}} arrived after the slot was taken. You have been refunded {{total}} in full. Sorry for the inconvenience.',
    email: {
      subject: 'Booking {{ref}} — refund issued',
      body: 'Hi {{name}},\n\nUnfortunately the slot for booking {{ref}} was no longer available by the time your payment completed. You have been refunded {{total}} in full. We apologise for the inconvenience.',
    },
  },
};

export function resolveTemplates(config) {
  const templates = config.notifications.templates;
  return typeof templates === 'string' ? DEFAULT_TEMPLATES : templates;
}
