import { describe, expect, it } from "vitest";
import { costUsd, lookupPrice } from "../src/pricing.js";

describe("pricing", () => {
  it("finds exact and dated model ids by longest prefix", () => {
    expect(lookupPrice("claude-sonnet-5-5")).toEqual({ inputPerMTok: 2, outputPerMTok: 10 });
    expect(lookupPrice("gpt-4o-mini-2024-07-18")).toEqual(lookupPrice("gpt-4o-mini"));
    expect(lookupPrice("gpt-4o-2024-08-06")).toEqual(lookupPrice("gpt-4o"));
    expect(lookupPrice("unknown-model")).toBeUndefined();
  });

  it("computes cost per million tokens, or null when the price is unknown", () => {
    const usage = { inputTokens: 1_000, outputTokens: 500 };
    expect(costUsd(usage, { inputPerMTok: 2, outputPerMTok: 10 })).toBeCloseTo(0.007);
    expect(costUsd(usage, undefined)).toBeNull();
  });
});
