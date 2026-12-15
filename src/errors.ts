export interface ProviderErrorOptions {
  /** Whether retrying the same request could succeed (rate limits, 5xx, network). */
  retryable: boolean;
  status?: number;
  /** Server-suggested wait before retrying, when the API sent one. */
  retryAfterMs?: number;
  cause?: unknown;
}

/** A provider failure normalized across vendors, so the runner can decide whether to retry. */
export class ProviderError extends Error {
  override readonly name = "ProviderError";
  readonly provider: string;
  readonly retryable: boolean;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(provider: string, message: string, options: ProviderErrorOptions) {
    super(message, { cause: options.cause });
    this.provider = provider;
    this.retryable = options.retryable;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** Raised when a single attempt exceeds its time budget. Always retryable. */
export class TimeoutError extends Error {
  override readonly name = "TimeoutError";
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Timed out after ${timeoutMs} ms`);
    this.timeoutMs = timeoutMs;
  }
}

/** Invalid suite file, report or CLI input. Never retried; maps to exit code 2 in the CLI. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof TimeoutError) return true;
  if (error instanceof ProviderError) return error.retryable;
  return false;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
