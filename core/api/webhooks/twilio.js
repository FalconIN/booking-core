// POST /webhooks/twilio-status (BUILD.md 8.5: "Handle Twilio status
// callbacks (signature-validated) to record delivery state"). Twilio posts
// application/x-www-form-urlencoded, signed via the X-Twilio-Signature
// header over the exact callback URL + form params — verified with
// twilio.validateRequest(authToken, signature, url, params), confirmed
// against current Twilio docs (source-driven-development). Uses
// TWILIO_AUTH_TOKEN_FOR_CALLBACKS if set, falling back to the main
// TWILIO_AUTH_TOKEN otherwise.

import Twilio from 'twilio';
import { badRequest } from '../../lib/errors.js';

const TERMINAL_FAILURE_STATUSES = new Set(['failed', 'undelivered']);

export function registerTwilioStatusRoute(router, { pool, authToken }) {
  router.post('/webhooks/twilio-status', { auth: 'signed-webhook', rateLimitTier: 'admin', rateLimitIdentify: () => 'webhooks:twilio' }, async (req, res) => {
    const signature = req.headers['x-twilio-signature'];
    if (!signature) throw badRequest('missing X-Twilio-Signature header');

    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const valid = Twilio.validateRequest(authToken, signature, url, req.body);
    if (!valid) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'invalid Twilio signature', request_id: req.requestId } });
      return;
    }

    const { MessageSid, MessageStatus, ErrorCode, ErrorMessage } = req.body;
    if (MessageSid && MessageStatus) {
      if (TERMINAL_FAILURE_STATUSES.has(MessageStatus)) {
        await pool.query(
          `UPDATE notifications_outbox SET status = 'failed', last_error = $1 WHERE provider_ref = $2`,
          [ErrorMessage ?? ErrorCode ?? MessageStatus, MessageSid]
        );
      }
      // Non-terminal statuses (queued/sent/delivered/...) don't need an
      // outbox row change — it's already 'sent' from the worker's own send.
    }
    res.status(200).send('ok');
  });
}
