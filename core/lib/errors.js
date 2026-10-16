// One error envelope for every API response: { error: { code, message, request_id, details? } }.
// Never leaks stack traces, SQL, or internal names to clients (see AppError.toResponseBody).

export class AppError extends Error {
  constructor(code, message, { status = 500, details = undefined, cause = undefined } = {}) {
    super(message, { cause });
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }

  toResponseBody(requestId) {
    const body = { error: { code: this.code, message: this.message, request_id: requestId } };
    if (this.details !== undefined) body.error.details = this.details;
    return body;
  }
}

// Stable error codes used across modules. Keep this list in sync with
// SPEC.md / BUILD.md section 9/10 named behaviours.
export const ErrorCodes = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  SLOT_UNAVAILABLE: 'SLOT_UNAVAILABLE',
  IDEMPOTENCY_MISMATCH: 'IDEMPOTENCY_MISMATCH',
  ILLEGAL_TRANSITION: 'ILLEGAL_TRANSITION',
  ALREADY_PAID: 'ALREADY_PAID',
  RATE_LIMITED: 'RATE_LIMITED',
  CONFLICT: 'CONFLICT',
  CONFIG_INVALID: 'CONFIG_INVALID',
  INTERNAL: 'INTERNAL',
};

export function badRequest(message, details) {
  return new AppError(ErrorCodes.VALIDATION_ERROR, message, { status: 400, details });
}

export function unauthorized(message = 'Authentication required') {
  return new AppError(ErrorCodes.UNAUTHORIZED, message, { status: 401 });
}

export function forbidden(message = 'Not allowed') {
  return new AppError(ErrorCodes.FORBIDDEN, message, { status: 403 });
}

export function notFound(message = 'Not found') {
  return new AppError(ErrorCodes.NOT_FOUND, message, { status: 404 });
}

export function conflict(code, message, details) {
  return new AppError(code, message, { status: 409, details });
}

export function rateLimited(message = 'Too many requests') {
  return new AppError(ErrorCodes.RATE_LIMITED, message, { status: 429 });
}

export function internal(message = 'Internal error', cause) {
  return new AppError(ErrorCodes.INTERNAL, message, { status: 500, cause });
}

export function isAppError(err) {
  return err instanceof AppError;
}
