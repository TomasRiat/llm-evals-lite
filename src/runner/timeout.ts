import { TimeoutError } from "../errors.js";

/**
 * Runs `fn` with an `AbortSignal` that fires after `timeoutMs`, and rejects with a
 * `TimeoutError` at that moment even if `fn` ignores the signal.
 * A non-positive or infinite `timeoutMs` disables the timeout.
 */
export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  if (!(timeoutMs > 0) || !Number.isFinite(timeoutMs)) return fn(controller.signal);

  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new TimeoutError(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });

  try {
    return await Promise.race([fn(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
