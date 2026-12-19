import type { Envelope, ErrorCode } from './types.js';

export class OrknexError extends Error {
  public readonly code: ErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'OrknexError';
    this.code = code;
    this.details = details;
  }
}

export function toErrorResponse(err: unknown, requestId: string): Envelope<never> {
  if (err instanceof OrknexError) {
    return {
      ok: false,
      requestId,
      error: {
        code: err.code,
        message: err.message,
      },
    };
  }
  const message = err instanceof Error ? err.message : 'Unexpected internal error';
  return {
    ok: false,
    requestId,
    error: {
      code: 'INTERNAL_ERROR',
      message,
    },
  };
}
