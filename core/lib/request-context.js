// Per-request context (request id, client IP) carried through async calls so
// deep code (audit logging) can record who/where without threading req
// through every function signature.
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();

export const runWithRequestContext = (ctx, fn) => storage.run(ctx, fn);
export const currentRequestContext = () => storage.getStore() ?? {};
