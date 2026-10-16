// Single place that picks the notify adapters from validated env — mirrors
// customers/auth/index.js and payments/adapter.js. Returns one adapter per
// channel; in 'fake' mode both channels share the SAME fake instance so a
// test can inspect one `calls` array covering everything that would have
// gone out, regardless of channel.

import { createTwilioAdapter } from './twilio-adapter.js';
import { createEmailAdapter } from './email-adapter.js';
import { createFakeNotifyAdapter } from './fake-adapter.js';

export function createNotifyAdapters(env) {
  if (env.NOTIFY_ADAPTER === 'live') {
    return {
      sms: createTwilioAdapter({ accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN, fromNumber: env.TWILIO_FROM_NUMBER }),
      email: createEmailAdapter({ host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM }),
    };
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('NOTIFY_ADAPTER=fake must never be used when NODE_ENV=production');
  }
  const fake = createFakeNotifyAdapter();
  return { sms: fake, email: fake };
}
