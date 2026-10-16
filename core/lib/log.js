// Structured JSON logging via pino, to stdout (PM2 captures it in production).
// Redaction is a hard requirement (BUILD.md section 10): never log tokens,
// full emails, phone numbers, card or intent secrets, or Authorization headers.

import pino from 'pino';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  '*.authorization',
  '*.token',
  '*.idToken',
  '*.id_token',
  '*.password',
  '*.email',
  '*.phone',
  '*.phone_e164',
  '*.stripeSecretKey',
  '*.client_secret',
  '*.card',
];

// `destination` is for tests (a writable stream); production logs to stdout.
export function createLogger({ level = process.env.LOG_LEVEL || 'info', name = 'booking-core', destination } = {}) {
  return pino({
    name,
    level,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    formatters: {
      level(label) {
        return { level: label };
      },
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  }, destination);
}

// One request-id child logger per request, attached by the api pipeline.
export function childForRequest(logger, requestId) {
  return logger.child({ request_id: requestId });
}
