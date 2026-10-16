// Dev auth adapter: local and test use ONLY. Never used in production — see
// the AUTH_ADAPTER=dev + NODE_ENV=production boot-time rejection in
// core/lib/config.js (dev-auth-refuses-production-boot), and the redundant
// guard here in case this factory is ever called directly.
//
// Token format: base64(JSON.stringify({ uid, email, role })). There is no
// signature, no expiry, no real verification — it exists so tests and local
// development can simulate any customer/staff/admin without a real Firebase
// project. A request can claim to be anyone, which is exactly why this must
// never run in production.

export function createDevAuthAdapter({ nodeEnv = process.env.NODE_ENV } = {}) {
  if (nodeEnv === 'production') {
    throw new Error('createDevAuthAdapter must never be used when NODE_ENV=production');
  }

  async function verifyToken(idToken) {
    if (!idToken || typeof idToken !== 'string') {
      throw new Error('missing token');
    }
    let decoded;
    try {
      decoded = JSON.parse(Buffer.from(idToken, 'base64').toString('utf8'));
    } catch {
      throw new Error('malformed dev token');
    }
    const { uid, email, role } = decoded;
    if (!uid || !['customer', 'staff', 'admin'].includes(role)) {
      throw new Error('dev token missing uid or valid role');
    }
    return { uid, email: email ?? null, role };
  }

  return { kind: 'dev', verifyToken };
}

// Test/dev convenience: the inverse of the format verifyToken expects.
export function encodeDevToken({ uid, email = null, role }) {
  return Buffer.from(JSON.stringify({ uid, email, role }), 'utf8').toString('base64');
}
