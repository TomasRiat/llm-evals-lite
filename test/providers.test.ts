import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/errors.js";
import { createProvider, parseProviderSpec } from "../src/providers/index.js";
import { loadMockFixture, MockProvider } from "../src/providers/mock.js";
import { isRetryableStatus, parseRetryAfter } from "../src/providers/sdk-errors.js";

describe("parseProviderSpec", () => {
  it("parses names with optional models", () => {
    expect(parseProviderSpec("mock")).toEqual({ name: "mock" });
    expect(parseProviderSpec("anthropic:claude-opus-5-5")).toEqual({
      name: "anthropic",
      model: "claude-opus-5-5",
    });
  });

  it("rejects unknown providers and empty models", () => {
    expect(() => parseProviderSpec("gemini")).toThrow(ConfigError);
    expect(() => parseProviderSpec("openai:")).toThrow(/Missing model/);
  });

  it("creates providers without touching the network", () => {
    expect(createProvider({ name: "anthropic" }).model).toBe("claude-sonnet-5-5");
    expect(createProvider({ name: "openai", model: "gpt-4.1" }).model).toBe("gpt-4.1");
    expect(createProvider({ name: "mock" }, { mock: { model: "fake", rules: [] } }).model).toBe(
      "fake",
    );
  });
});

describe("MockProvider", () => {
  it("matches rules by case, purpose and regex; first match wins", async () => {
    const mock = new MockProvider({
      rules: [
        { caseId: "a", response: "for a" },
        { purpose: "judge", response: "judge" },
        { match: "faucet", response: "plumbing" },
        { response: "fallback rule" },
      ],
    });
    const ask = (prompt: string, caseId?: string, purpose: "generate" | "judge" = "generate") =>
      mock.complete({ prompt, metadata: { purpose, ...(caseId ? { caseId } : {}) } });

    expect((await ask("x", "a")).text).toBe("for a");
    expect((await ask("x", "a", "judge")).text).toBe("judge");
    expect((await ask("new faucet")).text).toBe("plumbing");
    expect((await ask("other")).text).toBe("fallback rule");
    expect(mock.calls).toHaveLength(4);
  });

  it("estimates usage unless the rule sets it", async () => {
    const mock = new MockProvider({ rules: [{ response: "12345678" }] });
    const response = await mock.complete({ prompt: "abcd" });
    expect(response.usage).toEqual({ inputTokens: 1, outputTokens: 2 });
  });

  it("errors on unmatched requests unless a responder is given", async () => {
    await expect(
      new MockProvider().complete({ prompt: "x", metadata: { caseId: "z", purpose: "generate" } }),
    ).rejects.toThrow('No mock generate response for case "z"');
    const echo = new MockProvider({ respond: (request) => request.prompt.toUpperCase() });
    expect((await echo.complete({ prompt: "hi" })).text).toBe("HI");
  });

  it("stops waiting when the request is aborted", async () => {
    const mock = new MockProvider({ rules: [{ response: "late", latencyMs: 1_000 }] });
    const controller = new AbortController();
    const pending = mock.complete({ prompt: "x", signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
  });
});

describe("loadMockFixture", () => {
  it("serializes JSON responses and keeps rule options", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "llm-evals-"));
    const file = path.join(dir, "mock.json");
    await writeFile(
      file,
      JSON.stringify({
        model: "mock-large",
        price: { inputPerMTok: 1, outputPerMTok: 2 },
        rules: [{ caseId: "a", response: { total: 1 }, latencyMs: 5, failTimes: 1 }],
      }),
    );
    const fixture = await loadMockFixture(file);
    expect(fixture).toEqual({
      model: "mock-large",
      price: { inputPerMTok: 1, outputPerMTok: 2 },
      rules: [{ caseId: "a", response: '{\n  "total": 1\n}', latencyMs: 5, failTimes: 1 }],
    });
  });

  it("rejects invalid fixtures", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "llm-evals-"));
    const file = path.join(dir, "mock.json");
    await writeFile(file, JSON.stringify({ rules: [{ reply: "typo" }] }));
    await expect(loadMockFixture(file)).rejects.toThrow(ConfigError);
  });
});

describe("SDK error helpers", () => {
  it("retries timeouts, conflicts, rate limits and server errors only", () => {
    expect([408, 409, 429, 500, 529].every(isRetryableStatus)).toBe(true);
    expect([400, 401, 403, 404, 422].some(isRetryableStatus)).toBe(false);
  });

  it("parses retry-after in seconds or as an HTTP date", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("2", now)).toBe(2000);
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfter("soon", now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
  });
});
