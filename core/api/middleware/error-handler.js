import { isAppError, internal, AppError } from '../../lib/errors.js';

// Known client-error statuses that can arrive from middleware ahead of the
// handler (body-parser's PayloadTooLargeError, malformed JSON, etc.) rather
// than from our own AppError throws. Mapped to a safe, generic message —
// never the library's own error text, which can include internal details.
const KNOWN_CLIENT_STATUS = {
  400: ['VALIDATION_ERROR', 'Malformed request body'],
  413: ['PAYLOAD_TOO_LARGE', 'Request body too large'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type'],
};

// Last stage: maps any thrown/next(err) error to the stable envelope
// { error: { code, message, request_id, details? } }. Never leaks stack
// traces, SQL or internal names to the client — those go to the server log
// only.
export function errorHandlerMiddleware() {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    let appError;
    if (isAppError(err)) {
      appError = err;
    } else if (KNOWN_CLIENT_STATUS[err.status ?? err.statusCode]) {
      const [code, message] = KNOWN_CLIENT_STATUS[err.status ?? err.statusCode];
      appError = new AppError(code, message, { status: err.status ?? err.statusCode, cause: err });
    } else {
      appError = internal('Something went wrong', err);
    }
    if (appError.status >= 500) {
      req.log?.error({ err, code: appError.code }, 'request failed');
    } else {
      req.log?.warn({ code: appError.code, message: appError.message }, 'request rejected');
    }
    res.status(appError.status).json(appError.toResponseBody(req.requestId));
  };
}

export function notFoundMiddleware() {
  return (req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such route', request_id: req.requestId } });
  };
}
