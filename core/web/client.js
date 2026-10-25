// Booking Core API client (v1). Dependency-free ES module for browsers and Node
// 18+. It speaks the API's wire format as-is: request and response bodies are the
// snake_case JSON documented in docs/API.md, with no renaming, so what you read in
// the docs is what you get. Ships with the core; copy it into a frontend project or
// import it from the API origin (CORS allowlist permitting).
//
//   import { createClient } from '/core-web/client.js';
//   const api = createClient({ baseUrl: 'https://book.example.com', getToken: () => idToken });
//   const { packages } = await api.getPackages();

export class ApiError extends Error {
  constructor({ status, code, message, requestId = null, details = null, retryAfterSec = null }) {
    super(message);
    this.name = 'ApiError';
    this.status = status; // HTTP status; 0 for network failure/timeout
    this.code = code; // stable machine code, e.g. SLOT_UNAVAILABLE (docs/API.md)
    this.requestId = requestId; // quote this to the venue when reporting a problem
    this.details = details; // validation issues: [{ path, message }]
    this.retryAfterSec = retryAfterSec;
  }
  get retryable() {
    return this.status === 0 || [502, 503, 504].includes(this.status) || this.code === 'RATE_LIMITED';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`);
const qs = (params) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
};

export function createClient({ baseUrl = '', getToken = () => null, fetch: fetchImpl = globalThis.fetch, timeoutMs = 20_000, retries = 2, retryBaseMs = 300 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('createClient needs a fetch implementation');
  const root = `${baseUrl.replace(/\/$/, '')}/api/v1`;
  let token = null;

  async function request(method, path, { body, query, idempotent = method === 'GET', raw = false, requestId = rid() } = {}) {
    const attempts = idempotent ? retries + 1 : 1;
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const t = token ?? (await getToken());
        const res = await fetchImpl(`${root}${path}${qs(query)}`, {
          method,
          headers: { Accept: 'application/json', 'X-Request-Id': requestId, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(t ? { Authorization: `Bearer ${t}` } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        if (res.ok) {
          if (raw) return res.text();
          return res.status === 204 ? null : await res.json();
        }
        const payload = await res.json().catch(() => ({}));
        const e = payload?.error ?? {};
        lastError = new ApiError({
          status: res.status, code: e.code ?? 'HTTP_ERROR', message: e.message ?? `Request failed (${res.status})`,
          requestId: e.request_id ?? res.headers.get('x-request-id'), details: e.details ?? null,
          retryAfterSec: Number(res.headers.get('retry-after')) || null,
        });
      } catch (err) {
        lastError = err instanceof ApiError ? err : new ApiError({ status: 0, code: err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR', message: err?.name === 'AbortError' ? 'The request timed out' : 'Could not reach the server', requestId });
      } finally {
        clearTimeout(timer);
      }
      if (attempt < attempts && lastError.retryable) await sleep(Math.max(lastError.retryAfterSec ? lastError.retryAfterSec * 1000 : 0, retryBaseMs * 2 ** (attempt - 1)));
      else break;
    }
    throw lastError;
  }

  const g = (path, query) => request('GET', path, { query });
  const post = (path, body, opts) => request('POST', path, { body: body ?? {}, ...opts });
  const patch = (path, body) => request('PATCH', path, { body });

  const api = {
    baseUrl: root,
    ApiError,
    /** Set the bearer token explicitly (otherwise getToken() is called per request). */
    setToken(t) { token = t; },
    request,

    // --- Public (no sign-in) ---
    getConfig: () => g('/config'),
    getClientConfig: () => g('/client-config'),
    getPackages: () => g('/packages'),
    /** { package_key, month: 'YYYY-MM' } -> days; { package_key, date: 'YYYY-MM-DD' } -> slots. */
    getAvailability: ({ package_key, month, date, guests }) => g('/availability', { package_key, month, date, guests }),
    getAvailabilitySummary: () => g('/availability-summary'),
    /**
     * Server-priced quote. The client never computes a price that matters.
     * Pass `guests` for guest-counted packages, or `tickets`/`bundles` for a
     * `ticket_tiers` package (whose headcount the server derives from them).
     */
    quote: ({ package_key, guests, tickets, bundles, addons }) => post('/quote', { package_key, guests, tickets, bundles, addons }, { idempotent: true }),

    // --- Customer (bearer token) ---
    me: () => g('/me'),
    /** Create or resume a hold. Safe to retry: it is idempotent on idempotency_key. */
    hold: (body) => post('/bookings', body, { idempotent: true }),
    listBookings: () => g('/bookings'),
    getBooking: (id) => g(`/bookings/${id}`),
    abandon: (id) => post(`/bookings/${id}/abandon`),
    /** Payment Element client secret for a held booking (idempotent: same intent every time). */
    pay: (id) => post(`/bookings/${id}/pay`, {}, { idempotent: true }),
    cancelQuote: (id) => g(`/bookings/${id}/cancel-quote`),
    cancel: (id) => post(`/bookings/${id}/cancel`),
    editQuote: (id, changes) => post(`/bookings/${id}/edit-quote`, changes, { idempotent: true }),
    edit: (id, changes) => patch(`/bookings/${id}`, changes),
    /** .ics calendar file text for a booking. */
    ics: (id) => request('GET', `/bookings/${id}/ics`, { raw: true }),
    /**
     * After the payment provider reports success, the booking is confirmed by a webhook a moment
     * later. Poll until it is (or reaches another settled state, or the timeout passes).
     */
    async confirm(id, { timeoutMs: limit = 30_000, intervalMs = 1000 } = {}) {
      const deadline = Date.now() + limit;
      for (;;) {
        const { booking } = await api.getBooking(id);
        if (booking.state !== 'held' || booking.payment_status === 'paid') return booking;
        if (Date.now() >= deadline) return booking;
        await sleep(intervalMs);
      }
    },
  };

  // --- Staff/admin (bearer token with staff or admin role); used by the shared admin UI ---
  const A = '/admin';
  api.admin = {
    branding: () => g(`${A}/config`),
    today: () => g(`${A}/today`),
    health: () => g(`${A}/health`),
    listBookings: (params) => g(`${A}/bookings`, params),
    getBooking: (id) => g(`${A}/bookings/${id}`),
    createBooking: (body) => post(`${A}/bookings`, body),
    confirm: (id) => post(`${A}/bookings/${id}/confirm`),
    arrived: (id) => post(`${A}/bookings/${id}/arrived`),
    move: (id, body) => post(`${A}/bookings/${id}/move`, body),
    cancel: (id, body) => post(`${A}/bookings/${id}/cancel`, body),
    refund: (id, body) => post(`${A}/bookings/${id}/refund`, body),
    manualPayment: (id, body) => post(`${A}/bookings/${id}/manual-payment`, body),
    complete: (id) => post(`${A}/bookings/${id}/complete`),
    noShow: (id) => post(`${A}/bookings/${id}/no-show`),
    resendConfirmation: (id) => post(`${A}/bookings/${id}/resend-confirmation`),
    addNote: (id, note) => post(`${A}/bookings/${id}/note`, { note }),
    listBlocks: (params) => g(`${A}/blocks`, params),
    createBlock: (body) => post(`${A}/blocks`, body),
    deleteBlock: (id) => request('DELETE', `${A}/blocks/${id}`),
    listCustomers: (params) => g(`${A}/customers`, params),
    getCustomer: (id) => g(`${A}/customers/${id}`),
    updateCustomer: (id, body) => patch(`${A}/customers/${id}`, body),
    exportCustomer: (id) => g(`${A}/customers/${id}/export`),
    anonymiseCustomer: (id) => post(`${A}/customers/${id}/anonymise`),
    runSheet: (date) => g(`${A}/reports/run-sheet`, { date }),
    foodPrep: (date) => g(`${A}/reports/food-prep`, { date }),
    revenue: (params) => g(`${A}/reports/revenue`, params),
    auditLog: (params) => g(`${A}/audit-log`, params),
    /** CSV text of the bookings table for the given filters. */
    bookingsCsv: (params) => request('GET', `${A}/bookings`, { query: { ...params, format: 'csv' }, raw: true }),
  };

  return api;
}
