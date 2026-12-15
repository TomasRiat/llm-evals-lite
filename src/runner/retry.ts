import { isRetryable, ProviderError } from "../errors.js";

export interface BackoffOptions {
  /** Delay before the first retry, before jitter. */
  baseDelayMs: number;
  /** Upper bound for any single delay. */
  maxDelayMs: number;
  /** Growth per attempt. Defaults to 2. */
  factor?: number;
}

export interface RetryOptions extends BackoffOptions {
  /** Extra attempts after the first one. */
  retries: number;
  shouldRetry?: (error: unknown) => boolean;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests. Must return a number in [0, 1). */
  random?: () => number;
}

export type RetryResult<T> =
  { ok: true; value: T; attempts: number } | { ok: false; error: unknown; attempts: number };

/**
 * Exponential backoff with "equal jitter": half the delay is fixed, half is random.
 * That keeps a floor under each wait while still spreading out concurrent retries.
 */
export function backoffDelay(attempt: number, options: BackoffOptions, random = Math.random) {
  const exponential = options.baseDelayMs * (options.factor ?? 2) ** (attempt - 1);
  const capped = Math.min(options.maxDelayMs, exponential);
  return capped / 2 + random() * (capped / 2);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Calls `fn` until it succeeds, a non-retryable error occurs, or retries run out.
 * Never throws: the result says what happened and how many attempts it took.
 * A server-provided `retry-after` wins over the computed delay (still capped).
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<RetryResult<T>> {
  const shouldRetry = options.shouldRetry ?? isRetryable;
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 1; ; attempt++) {
    try {
      return { ok: true, value: await fn(attempt), attempts: attempt };
    } catch (error) {
      if (attempt > options.retries || !shouldRetry(error)) {
        return { ok: false, error, attempts: attempt };
      }
      const suggested = error instanceof ProviderError ? error.retryAfterMs : undefined;
      const delayMs = Math.min(
        options.maxDelayMs,
        suggested ?? backoffDelay(attempt, options, options.random),
      );
      options.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
}
