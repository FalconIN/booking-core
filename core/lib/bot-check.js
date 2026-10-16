// Pluggable bot check (BUILD.md section 10). OFF by default. When BOT_CHECK is
// "turnstile" the booking-hold route requires a token the browser got from the
// Cloudflare Turnstile widget and verifies it server-side. The verify URL and
// secret come from the environment (no hard-coded hosts); `fetchFn` is
// injectable so tests never touch the network.
export function createBotCheck(env, { fetchFn = globalThis.fetch } = {}) {
  if (!env.BOT_CHECK || env.BOT_CHECK === 'off') {
    return { enabled: false, verify: async () => true };
  }
  if (env.BOT_CHECK !== 'turnstile') throw new Error(`unknown BOT_CHECK "${env.BOT_CHECK}"`);
  if (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_VERIFY_URL) throw new Error('BOT_CHECK=turnstile requires TURNSTILE_SECRET_KEY and TURNSTILE_VERIFY_URL');
  return {
    enabled: true,
    async verify({ token, ip }) {
      if (!token) return false;
      try {
        const res = await fetchFn(env.TURNSTILE_VERIFY_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token, ...(ip ? { remoteip: ip } : {}) }),
        });
        const body = await res.json();
        return body.success === true;
      } catch {
        return false; // fail closed: if we cannot verify, we do not accept
      }
    },
  };
}
