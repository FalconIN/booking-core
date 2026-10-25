// JSON key-case conversion for the public API. The wire format (v1) is
// snake_case everywhere, matching the venue config, quotes and error envelope;
// modules use camelCase internally. The router converts request input after
// validation and responses on the way out. Both directions are idempotent.
const toCamel = (k) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const toSnake = (k) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function mapKeys(value, fn) {
  if (Array.isArray(value)) return value.map((v) => mapKeys(v, fn));
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [fn(k), mapKeys(v, fn)]));
}

export const camelizeDeep = (value) => mapKeys(value, toCamel);
export const snakeizeDeep = (value) => mapKeys(value, toSnake);
