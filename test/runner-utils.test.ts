import { describe, expect, it, vi } from "vitest";
import { ProviderError, TimeoutError } from "../src/errors.js";
import { mapWithConcurrency } from "../src/runner/pool.js";
import { backoffDelay, withRetry } from "../src/runner/retry.js";
import { withTimeout } from "../src/runner/timeout.js";

const transient = () => new ProviderError("test", "503", { retryable: true, status: 503 });

describe("mapWithConcurrency", () => {
  it("never exceeds the limit and preserves order", async () => {
    let active = 0;
    let peak = 0;
    const results = await mapWithConcurrency([30, 10, 20, 5, 15], 2, async (ms, index) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, ms));
      active -= 1;
      return index;
    });
    expect(results).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
  });

  it("rejects invalid limits", async () => {
    await expect(mapWithConcurrency([1], 0, () => Promise.resolve(1))).rejects.toThrow(RangeError);
  });
});

describe("backoffDelay", () => {
  const options = { baseDelayMs: 100, maxDelayMs: 1_000, factor: 2 };

  it("grows exponentially within [cap/2, cap]", () => {
    expect(backoffDelay(1, options, () => 0)).toBe(50);
    expect(backoffDelay(1, options, () => 0.999)).toBeCloseTo(99.95);
    expect(backoffDelay(3, options, () => 0)).toBe(200);
  });

  it("is capped by maxDelayMs", () => {
    expect(backoffDelay(10, options, () => 0.999)).toBeLessThanOrEqual(1_000);
  });
});

describe("withRetry", () => {
  const fast = { retries: 3, baseDelayMs: 100, maxDelayMs: 1_000, random: () => 0 };

  it("retries retryable errors with backoff and reports attempts", async () => {
    const sleeps: number[] = [];
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(transient())
      .mockRejectedValueOnce(new TimeoutError(10))
      .mockResolvedValue("ok");
    const result = await withRetry(fn, {
      ...fast,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    expect(result).toEqual({ ok: true, value: "ok", attempts: 3 });
    expect(sleeps).toEqual([50, 100]);
  });

  it("does not retry non-retryable errors", async () => {
    const error = new ProviderError("test", "bad request", { retryable: false, status: 400 });
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(error);
    const result = await withRetry(fn, { ...fast, sleep: () => Promise.resolve() });
    expect(result).toEqual({ ok: false, error, attempts: 1 });
  });

  it("gives up after the configured retries", async () => {
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(transient());
    const result = await withRetry(fn, { ...fast, retries: 2, sleep: () => Promise.resolve() });
    expect(result).toMatchObject({ ok: false, attempts: 3 });
  });

  it("honors retry-after, capped by maxDelayMs", async () => {
    const sleeps: number[] = [];
    const limited = new ProviderError("test", "429", { retryable: true, retryAfterMs: 5_000 });
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(limited)
      .mockResolvedValue("ok");
    await withRetry(fn, {
      ...fast,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    expect(sleeps).toEqual([1_000]);
  });
});

describe("withTimeout", () => {
  it("resolves when fast enough", async () => {
    await expect(withTimeout(() => Promise.resolve(1), 100)).resolves.toBe(1);
  });

  it("rejects with TimeoutError and aborts the signal", async () => {
    let signal: AbortSignal | undefined;
    const slow = withTimeout((s) => {
      signal = s;
      return new Promise<never>(() => undefined);
    }, 20);
    await expect(slow).rejects.toBeInstanceOf(TimeoutError);
    expect(signal?.aborted).toBe(true);
  });

  it("is disabled for non-positive timeouts", async () => {
    await expect(withTimeout(() => Promise.resolve("ok"), 0)).resolves.toBe("ok");
  });
});
