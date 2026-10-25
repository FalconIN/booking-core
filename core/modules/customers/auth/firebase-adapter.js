// Firebase auth adapter: production and any environment with real Firebase
// credentials configured. Roles come only from verified custom claims, never
// from the request body (hard rule 12 / BUILD.md 8.4).

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export function createFirebaseAuthAdapter({ projectId, clientEmail, privateKey }) {
  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('createFirebaseAuthAdapter requires projectId, clientEmail and privateKey');
  }
  const app =
    getApps().find((a) => a.name === 'booking-core') ??
    initializeApp(
      {
        credential: cert({ projectId, clientEmail, privateKey: privateKey.replace(/\\n/g, '\n') }),
      },
      'booking-core'
    );
  const auth = getAuth(app);

  async function verifyToken(idToken) {
    if (!idToken || typeof idToken !== 'string') {
      throw new Error('missing token');
    }
    // checkRevoked: true per BUILD.md 8.4 ("Admin routes verify tokens with
    // revocation checking") — applied to every token, not just admin, since
    // revocation checking is cheap and uniformly safer.
    const decoded = await auth.verifyIdToken(idToken, true);
    const role = decoded.role ?? 'customer';
    if (!['customer', 'staff', 'admin'].includes(role)) {
      throw new Error(`unknown role claim "${role}"`);
    }
    // `name` is a standard Firebase ID-token claim. It is display only (the
    // admin greets by it); nothing is ever authorised from it.
    return { uid: decoded.uid, email: decoded.email ?? null, name: decoded.name ?? null, role };
  }

  return { kind: 'firebase', verifyToken };
}
