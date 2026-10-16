// Real Twilio SMS adapter — the only file that imports the `twilio`
// package for outbound sends (core/api/webhooks/twilio.js handles the
// inbound status-callback signature check separately).
//
// API shape verified against current Twilio docs (source-driven-development,
// BUILD.md section 0): `client.messages.create({ to, from, body })` returns
// a Message resource with `.sid` and `.status`.

import Twilio from 'twilio';

export function createTwilioAdapter({ accountSid, authToken, fromNumber }) {
  if (!accountSid || !authToken || !fromNumber) {
    throw new TypeError('createTwilioAdapter requires accountSid, authToken and fromNumber');
  }
  const client = Twilio(accountSid, authToken);

  async function send({ to, body }) {
    const message = await client.messages.create({ to, from: fromNumber, body });
    return { providerMessageId: message.sid, status: message.status };
  }

  return { kind: 'twilio', send };
}
