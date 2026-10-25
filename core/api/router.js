import express from 'express';
import { rateLimitMiddleware, checkRateLimit } from './middleware/rate-limit.js';
import { authMiddleware } from './middleware/auth.js';
import { validationMiddleware } from './middleware/validate.js';
import { camelizeDeep, snakeizeDeep } from '../lib/case.js';

const VALID_AUTH_TIERS = ['public', 'customer', 'staff', 'admin', 'signed-webhook'];

// The "one API front door" (ARCHITECTURE.md section 5): every route is
// registered through this factory, which composes rate-limit, auth and
// validation in fixed order before the handler. request-id, security
// headers and the body-size limit are applied globally in server.js, ahead
// of any router — they don't vary per route, so there's nothing to compose
// here for those stages.
//
// A route that omits `auth` cannot be registered: this throws synchronously
// at startup (route registration happens at boot, not per-request), which is
// what makes "a route that skips the pipeline cannot be registered" literally
// true rather than a style guideline.
export function createRouterFactory({ pool, authAdapter, rateLimitTiers }) {
  const router = express.Router();

  // Failed or missing credentials count against the 'auth' tier per IP, so
  // token guessing is throttled much harder than normal traffic (BUILD.md 10).
  const authFailureLimiter = async (req) => !(await checkRateLimit(pool, { bucket: `auth:${req.ip}`, ...rateLimitTiers.auth }));

  // Every registered route, for the OpenAPI conformance test and tooling.
  const routes = [];

  // v1 wire format is snake_case. Input was validated as snake_case; handlers and
  // modules use camelCase, so convert after validation. Responses are converted back.
  const wireFormat = (req, res, next) => {
    if (!req.path.startsWith('/api/v1/')) return next();
    if (req.body && typeof req.body === 'object') req.body = camelizeDeep(req.body);
    if (req.query && typeof req.query === 'object') req.query = camelizeDeep(req.query);
    const json = res.json.bind(res);
    res.json = (payload) => json(snakeizeDeep(payload));
    next();
  };

  function register(method) {
    return (path, options, handler) => {
      if (!options || typeof options !== 'object') {
        throw new Error(`Route ${method.toUpperCase()} ${path} is missing its options object (must declare { auth })`);
      }
      if (!VALID_AUTH_TIERS.includes(options.auth)) {
        throw new Error(`Route ${method.toUpperCase()} ${path} must declare a valid auth tier: one of ${VALID_AUTH_TIERS.join(', ')}`);
      }

      routes.push({ method: method.toUpperCase(), path, auth: options.auth });
      const tierName = options.rateLimitTier ?? defaultRateLimitTier(options.auth);
      const identify = options.rateLimitIdentify ?? ((req) => req.ip);

      router[method](
        path,
        rateLimitMiddleware(pool, rateLimitTiers, tierName, identify),
        authMiddleware(authAdapter, options.auth, { onFailure: authFailureLimiter }),
        validationMiddleware(options.schema),
        wireFormat,
        wrapAsync(handler)
      );
    };
  }

  return {
    get: register('get'),
    post: register('post'),
    patch: register('patch'),
    put: register('put'),
    delete: register('delete'),
    expressRouter: router,
    routes,
  };
}

function defaultRateLimitTier(authTier) {
  if (authTier === 'admin' || authTier === 'staff') return 'admin';
  return 'global';
}

function wrapAsync(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export { VALID_AUTH_TIERS };
