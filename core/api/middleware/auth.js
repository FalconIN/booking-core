import { unauthorized, forbidden } from '../../lib/errors.js';

const ROLE_RANK = { customer: 1, staff: 2, admin: 3 };
const TIER_MIN_ROLE = { customer: 'customer', staff: 'staff', admin: 'admin' };

// Verifies the declared auth requirement and populates req.actor from
// verified claims only — never from the request body (hard rule 12).
// `tier` is one of 'public' | 'customer' | 'staff' | 'admin' | 'signed-webhook'.
// 'signed-webhook' routes verify their own provider signature elsewhere
// (core/api/webhooks/*) and skip bearer-token auth entirely.
export function authMiddleware(adapter, tier) {
  return async (req, res, next) => {
    if (tier === 'public' || tier === 'signed-webhook') {
      req.actor = null;
      return next();
    }

    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    if (!token) {
      next(unauthorized('Missing Authorization bearer token'));
      return;
    }

    try {
      const claims = await adapter.verifyToken(token);
      req.actor = claims; // { uid, email, role }
    } catch (err) {
      next(unauthorized('Invalid or expired token'));
      return;
    }

    const minRole = TIER_MIN_ROLE[tier];
    if (minRole && ROLE_RANK[req.actor.role] < ROLE_RANK[minRole]) {
      next(forbidden(`Requires role "${minRole}" or higher`));
      return;
    }
    next();
  };
}
