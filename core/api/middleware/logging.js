import { childForRequest } from '../../lib/log.js';

// Attaches a request-scoped child logger (req.log) and logs one line per
// completed request with status, duration and request-id. Redaction rules
// live in core/lib/log.js and apply to everything logged here.
export function requestLoggingMiddleware(baseLogger) {
  return (req, res, next) => {
    req.log = childForRequest(baseLogger, req.requestId);
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      req.log.info({ method: req.method, path: req.path, status: res.statusCode, duration_ms: Math.round(durationMs) }, 'request completed');
    });
    next();
  };
}
