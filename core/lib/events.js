// In-process event bus (ARCHITECTURE.md section 5: "An in-process event bus
// lets modules react to each other without importing each other's
// internals"). Deliberately NOT the mechanism for anything that must be
// atomic with a database transaction — the booking confirm/cancel that has
// to happen exactly once alongside a payment webhook is a direct function
// call inside that same transaction (see core/modules/payments/index.js).
// This bus is for best-effort, non-critical reactions only (logging now;
// Phase 5's notify.enqueue is the first real consumer) — "a notification
// failure never blocks or rolls back a booking" is only true if the thing
// notify hangs off of can't itself block anything.
//
// emit() is synchronous and fire-and-forget: each handler runs in its own
// try/catch so one broken listener can never break another, or the emitter.

export function createEventBus() {
  const listeners = new Map();

  function on(eventName, handler) {
    if (!listeners.has(eventName)) listeners.set(eventName, []);
    listeners.get(eventName).push(handler);
  }

  function emit(eventName, payload) {
    for (const handler of listeners.get(eventName) ?? []) {
      try {
        const result = handler(payload);
        if (result && typeof result.catch === 'function') {
          result.catch((err) => reportListenerError(eventName, err));
        }
      } catch (err) {
        reportListenerError(eventName, err);
      }
    }
  }

  function reportListenerError(eventName, err) {
    // No logger is threaded through here by design (events.js has no
    // dependencies) — callers that care about these failures pass a logging
    // handler via `on()` itself. Falling back to console keeps a broken
    // listener from vanishing silently.
    console.error(`event bus: listener for "${eventName}" failed:`, err);
  }

  return { on, emit };
}
