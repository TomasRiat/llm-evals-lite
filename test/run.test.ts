import { describe, expect, it } from "vitest";
import { MockProvider } from "../src/providers/mock.js";
import { runEvals } from "../src/runner/run.js";
import { makeSuite } from "./helpers.js";

const quoteSuite = makeSuite({
  name: "quotes",
  system: "Return JSON.",
  prompt: "Dictation: {{input}}",
  expect: [{ type: "json" }],
  cases: [
    {
      id: "ok",
      input: "faucet 85",
      tags: ["plumbing"],
      expect: [{ type: "numeric", path: "total", expected: 85 }],
    },
    {
      id: "wrong-total",
      input: "faucet 85 + labor 80",
      tags: ["plumbing", "math"],
      expect: [{ type: "numeric", path: "total", expected: 165 }],
    },
    { id: "judged", input: "x", tags: ["style"], expect: [{ type: "judge", rubric: "Polite." }] },
  ],
});

const provider = () =>
  new MockProvider({
    model: "claude-sonnet-5-5",
    rules: [
      { caseId: "ok", response: '{"total": 85}', usage: { inputTokens: 1000, outputTokens: 100 } },
      { caseId: "wrong-total", response: '{"total": 85}' },
      { caseId: "judged", response: '{"text": "Thanks!"}' },
    ],
  });

describe("runEvals", () => {
  it("runs every case and builds a summary", async () => {
    const report = await runEvals([quoteSuite], { provider: provider() });

    expect(report.provider).toEqual({ name: "mock", model: "claude-sonnet-5-5" });
    expect(report.cases.map((c) => [c.id, c.status])).toEqual([
      ["ok", "pass"],
      ["wrong-total", "fail"],
      ["judged", "pass"],
    ]);
    expect(report.summary).toMatchObject({
      total: 3,
      passed: 2,
      failed: 1,
      errored: 0,
      skippedAssertions: 1,
      byTag: { plumbing: { total: 2, passed: 1, passRate: 0.5 } },
    });
    expect(report.summary.passRate).toBeCloseTo(2 / 3);
  });

  it("renders the prompt and system and tags the request", async () => {
    const mock = provider();
    await runEvals([quoteSuite], { provider: mock, concurrency: 1 });
    expect(mock.calls[0]).toMatchObject({
      system: "Return JSON.",
      prompt: "Dictation: faucet 85",
      metadata: { caseId: "ok", purpose: "generate" },
    });
    expect(mock.calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("records usage and cost from the built-in price table or an override", async () => {
    const report = await runEvals([quoteSuite], { provider: provider() });
    const ok = report.cases[0]!;
    expect(ok.usage).toEqual({ inputTokens: 1000, outputTokens: 100 });
    expect(ok.costUsd).toBeCloseTo((1000 * 2 + 100 * 10) / 1e6);
    expect(ok.servedModel).toBe("claude-sonnet-5-5");
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0);

    const free = await runEvals([quoteSuite], {
      provider: provider(),
      price: { inputPerMTok: 0, outputPerMTok: 0 },
    });
    expect(free.summary.costUsd).toBe(0);

    const unknown = await runEvals([quoteSuite], {
      provider: new MockProvider({ respond: () => "{}" }),
    });
    expect(unknown.summary.costUsd).toBeNull();
  });

  it("uses the judge provider when given", async () => {
    const judge = new MockProvider({
      model: "claude-haiku-5-5",
      rules: [{ purpose: "judge", response: '{"score": 0.4, "reason": "Curt."}' }],
    });
    const report = await runEvals([quoteSuite], { provider: provider(), judge });
    const judged = report.cases.find((c) => c.id === "judged")!;
    expect(judged.status).toBe("fail");
    expect(judged.judgeCostUsd).toBeGreaterThan(0);
    expect(report.judge).toEqual({ name: "mock", model: "claude-haiku-5-5" });
    expect(report.summary.skippedAssertions).toBe(0);
  });

  it("retries transient failures and counts attempts", async () => {
    const flaky = new MockProvider({ rules: [{ response: "hello", failTimes: 2 }] });
    const report = await runEvals([makeSuite()], {
      provider: flaky,
      retries: 2,
      backoff: { baseDelayMs: 1, maxDelayMs: 2 },
    });
    expect(report.cases[0]).toMatchObject({ status: "pass", attempts: 3 });
  });

  it("marks a case as error when retries run out", async () => {
    const down = new MockProvider({ rules: [{ response: "hello", failTimes: 5 }] });
    const report = await runEvals([makeSuite()], {
      provider: down,
      retries: 1,
      backoff: { baseDelayMs: 1, maxDelayMs: 2 },
    });
    expect(report.cases[0]).toMatchObject({
      status: "error",
      attempts: 2,
      output: null,
      error: "Simulated transient failure (503)",
    });
    expect(report.summary).toMatchObject({ errored: 1, passRate: 0, latencyMs: null });
  });

  it("times out slow calls", async () => {
    const slow = new MockProvider({ rules: [{ response: "hello", latencyMs: 200 }] });
    const report = await runEvals([makeSuite()], { provider: slow, timeoutMs: 20, retries: 0 });
    expect(report.cases[0]).toMatchObject({ status: "error", error: "Timed out after 20 ms" });
  });

  it("filters cases by tag", async () => {
    const report = await runEvals([quoteSuite], { provider: provider(), tags: ["math", "style"] });
    expect(report.cases.map((c) => c.id)).toEqual(["wrong-total", "judged"]);
    expect(report.options.tags).toEqual(["math", "style"]);
  });

  it("reports progress after each case", async () => {
    const seen: string[] = [];
    await runEvals([quoteSuite], {
      provider: provider(),
      onCaseComplete: (result, { done, total }) => seen.push(`${done}/${total} ${result.id}`),
    });
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)).toMatch(/^3\/3 /);
  });
});
