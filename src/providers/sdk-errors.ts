import { ProviderError } from "../errors.js";

type ErrorClass = abstract new (...args: never[]) => Error;

/** The error classes shared by the official Anthropic and OpenAI TypeScript SDKs. */
export interface SdkErrorClasses {
  APIError: ErrorClass;
  APIConnectionError: ErrorClass;
}

const RETRYABLE_STATUS = new Set([408, 409, 429]);

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status) || status >= 500;
}

/** Parses a `retry-after` header given in seconds or as an HTTP date. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** Maps an SDK exception to a `ProviderError` that the runner knows how to retry. */
export function toProviderError(
  provider: string,
  error: unknown,
  classes: SdkErrorClasses,
): ProviderError {
  if (error instanceof ProviderError) return error;
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof classes.APIConnectionError) {
    return new ProviderError(provider, message, { retryable: true, cause: error });
  }
  if (error instanceof classes.APIError) {
    const { status, headers } = error as Error & { status?: unknown; headers?: unknown };
    if (typeof status === "number") {
      const retryAfter =
        headers instanceof Headers ? parseRetryAfter(headers.get("retry-after")) : undefined;
      return new ProviderError(provider, message, {
        retryable: isRetryableStatus(status),
        status,
        ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
        cause: error,
      });
    }
  }
  return new ProviderError(provider, message, { retryable: false, cause: error });
}

/** Turns "module not found" for an optional SDK into an actionable message. */
export function missingSdkError(provider: string, pkg: string, error: unknown): ProviderError {
  return new ProviderError(
    provider,
    `The ${provider} provider needs the "${pkg}" package. Install it with: npm install ${pkg}`,
    { retryable: false, cause: error },
  );
}
