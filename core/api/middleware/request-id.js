import { newRequestId } from '../../lib/ids.js';
import { runWithRequestContext } from '../../lib/request-context.js';

// Generates or propagates X-Request-Id, attaches it to req and (via the
// caller) to the logger context. First stage of every route's pipeline.
export function requestIdMiddleware() {
  return (req, res, next) => {
    const incoming = req.headers['x-request-id'];
    req.requestId = typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128 ? incoming : newRequestId();
    res.setHeader('X-Request-Id', req.requestId);
    runWithRequestContext({ requestId: req.requestId, ip: req.ip }, next);
  };
}
