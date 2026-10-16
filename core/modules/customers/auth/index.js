import { createDevAuthAdapter } from './dev-adapter.js';
import { createFirebaseAuthAdapter } from './firebase-adapter.js';

// Single place that picks the adapter from validated env (core/lib/config.js
// has already rejected AUTH_ADAPTER=dev + NODE_ENV=production before this
// ever runs, but the dev adapter itself also refuses in that case).
export function createAuthAdapter(env) {
  if (env.AUTH_ADAPTER === 'firebase') {
    return createFirebaseAuthAdapter({
      projectId: env.FIREBASE_PROJECT_ID,
      clientEmail: env.FIREBASE_CLIENT_EMAIL,
      privateKey: env.FIREBASE_PRIVATE_KEY,
    });
  }
  return createDevAuthAdapter({ nodeEnv: env.NODE_ENV });
}

export { encodeDevToken } from './dev-adapter.js';
