// Postgres-backed rate limiting (hard rule 5: no in-memory state that
// assumes a single process). Fixed-window counter keyed by (tier, identifier),
// using the rate_limits table. Safe across multiple server processes because
// the increment-and-check is one atomic UPSERT.

// Sensible defaults in code (BUILD.md section 10); each is overridable via an
// env var of the same name, parsed by the caller (core/lib/config.js) and
// passed in here as `overrides`.
const DEFAULT_TIERS = {
  global: { windowSec: 60, limit: 120 }, // per IP
  auth: { windowSec: 60, limit: 10 }, // login/signup attempts
  hold: { windowSec: 60, limit: 8 }, // creating a booking hold
  payment: { windowSec: 60, limit: 20 }, // payment-related calls
  admin: { windowSec: 60, limit: 300 }, // looser, staff/admin
  password_reset: { windowSec: 60, limit: 5 },
};

// Env overrides: RATE_LIMIT_<TIER>_LIMIT and RATE_LIMIT_<TIER>_WINDOW_SEC
// (TIER upper-case, e.g. RATE_LIMIT_HOLD_LIMIT=5). Validated in config.js.
export const RATE_LIMIT_TIER_NAMES = Object.keys(DEFAULT_TIERS);
export function rateLimitOverridesFromEnv(env) {
  const out = {};
  for (const tier of RATE_LIMIT_TIER_NAMES) {
    const key = tier.toUpperCase();
    const limit = env[`RATE_LIMIT_${key}_LIMIT`];
    const windowSec = env[`RATE_LIMIT_${key}_WINDOW_SEC`];
    if (limit !== undefined || windowSec !== undefined) out[tier] = { ...(limit !== undefined ? { limit } : {}), ...(windowSec !== undefined ? { windowSec } : {}) };
  }
  return out;
}

export function buildRateLimitTiers(overrides = {}) {
  const tiers = {};
  for (const [name, defaults] of Object.entries(DEFAULT_TIERS)) {
    tiers[name] = { ...defaults, ...(overrides[name] ?? {}) };
  }
  return tiers;
}

// Returns true if the call is allowed, false if the bucket is over limit.
// `identifier` is typically req.ip, a customer id, or a phone number,
// depending on tier.
export async function checkRateLimit(pool, { bucket, windowSec, limit }) {
  const windowStart = new Date(Math.floor(Date.now() / (windowSec * 1000)) * windowSec * 1000);
  const { rows } = await pool.query(
    `INSERT INTO rate_limits (bucket, window_start, count)
     VALUES ($1, $2, 1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET count = rate_limits.count + 1
     RETURNING count`,
    [bucket, windowStart]
  );
  return rows[0].count <= limit;
}

// `tier` is a string naming one of the tiers, or a function (req) => tier,
// so a route can vary its tier by method/path if needed.
// `identify` is (req) => string, defaulting to req.ip.
export function rateLimitMiddleware(pool, tiers, tier, identify = (req) => req.ip) {
  return async (req, res, next) => {
    try {
      const tierName = typeof tier === 'function' ? tier(req) : tier;
      const config = tiers[tierName];
      if (!config) throw new Error(`unknown rate limit tier "${tierName}"`);
      const identifier = identify(req);
      const bucket = `${tierName}:${identifier}`;
      const allowed = await checkRateLimit(pool, { bucket, windowSec: config.windowSec, limit: config.limit });
      if (!allowed) {
        res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests', request_id: req.requestId } });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
