/**
 * An error whose message is safe to show to clients and write to logs.
 * Messages must never contain record content — only IDs, statuses, and codes.
 * Any other error is treated as potentially sensitive.
 */
export class PublicError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PublicError';
    this.status = status;
    this.code = code;
  }
}
