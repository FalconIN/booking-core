// Extra response/request hardening on top of helmet (BUILD.md section 10).
import { AppError } from '../../lib/errors.js';

// helmet does not send Permissions-Policy. Everything not listed is denied;
// `payment` is delegated to Stripe's frame so the Payment Element works.
export function permissionsPolicyMiddleware() {
  return (req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://js.stripe.com")');
    next();
  };
}

// "Content-type enforced": a request with a body must say it is JSON, so a
// form post or text/plain cross-site request can never reach a handler.
// Webhooks are exempt: their providers choose the content type and they are
// signature-verified instead.
export function requireJsonBodyMiddleware() {
  return (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH'].includes(req.method) || req.path.startsWith('/webhooks/')) return next();
    const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    if (!hasBody) return next();
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return next(new AppError('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json', { status: 415 }));
    return next();
  };
}

// CORS allowlist from venue.domains only. The app and site are same-origin, so
// by default no cross-origin request is allowed at all. A venue lists its own
// public domains in venue.json; `TODO` placeholders are ignored.
const SCHEME = 'https://';
export function corsAllowlist(domains, { allowLocalhost = false } = {}) {
  const allowed = new Set();
  for (const d of domains) {
    if (!d || d === 'TODO') continue;
    allowed.add(`${SCHEME}${d}`);
    allowed.add(`${SCHEME}www.${d}`);
  }
  return {
    allowed,
    middleware() {
      return (req, res, next) => {
        const origin = req.headers.origin;
        if (!origin) return next();
        const ok = allowed.has(origin) || (allowLocalhost && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
        if (ok) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Request-Id');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE');
        }
        if (req.method === 'OPTIONS') return res.status(ok ? 204 : 403).end();
        return next();
      };
    },
  };
}
