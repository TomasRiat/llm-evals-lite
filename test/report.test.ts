import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { compareReports } from "../src/report/compare.js";
import {
  createStyle,
  formatComparison,
  formatRunReport,
  renderTable,
} from "../src/report/format.js";
import { buildSummary, percentile } from "../src/report/summary.js";
import type { CaseResult, EvalReport } from "../src/runner/run.js";

const result = (id: string, status: CaseResult["status"], extra: Partial<CaseResult> = {}) =>
  ({
    suite: "s",
    id,
    tags: [],
    status,
    input: "in",
    output: status === "error" ? null : "out",
    assertions: [],
    latencyMs: status === "error" ? null : 100,
    attempts: 1,
    usage: status === "error" ? null : { inputTokens: 10, outputTokens: 5 },
    costUsd: status === "error" ? null : 0.001,
    judgeCostUsd: null,
    ...extra,
  }) satisfies CaseResult;

const report = (model: string, cases: CaseResult[]): EvalReport => ({
  version: 1,
  startedAt: "2026-01-01T00:00:00.000Z",
  durationMs: 1234,
  provider: { name: "mock", model },
  options: { concurrency: 4, retries: 2, timeoutMs: 60_000, tags: [] },
  summary: buildSummary(cases),
  cases,
});

describe("buildSummary", () => {
  it("computes percentiles with nearest rank", () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([], 50)).toBe(0);
  });

  it("aggregates statuses, cost, latency and tokens", () => {
    const summary = buildSummary([
      result("a", "pass", { latencyMs: 100, tags: ["x"] }),
      result("b", "fail", { latencyMs: 300, tags: ["x"] }),
      result("c", "error"),
    ]);
    expect(summary).toMatchObject({
      total: 3,
      passed: 1,
      failed: 1,
      errored: 1,
      latencyMs: { p50: 100, p95: 300, mean: 200 },
      tokens: { input: 20, output: 10 },
      byTag: { x: { total: 2, passed: 1, passRate: 0.5 } },
    });
    expect(summary.costUsd).toBeCloseTo(0.002);
  });

  it("handles empty runs", () => {
    expect(buildSummary([])).toMatchObject({
      total: 0,
      passRate: 0,
      costUsd: null,
      latencyMs: null,
    });
  });
});

describe("compareReports", () => {
  it("classifies per-case changes and deltas", () => {
    const a = report("model-a", [
      result("same", "pass"),
      result("fixed", "fail"),
      result("broke", "pass"),
      result("gone", "pass"),
    ]);
    const b = report("model-b", [
      result("same", "pass", { latencyMs: 50, costUsd: 0.0005 }),
      result("fixed", "pass", { latencyMs: 50, costUsd: 0.0005 }),
      result("broke", "error"),
      result("new", "fail", { latencyMs: 50, costUsd: 0.0005 }),
    ]);
    const comparison = compareReports(a, b);

    expect(Object.fromEntries(comparison.cases.map((c) => [c.key, c.change]))).toEqual({
      "s/same": "unchanged",
      "s/fixed": "fixed",
      "s/broke": "regressed",
      "s/gone": "removed",
      "s/new": "added",
    });
    expect(comparison.counts).toEqual({
      fixed: 1,
      regressed: 1,
      unchanged: 1,
      added: 1,
      removed: 1,
    });
    expect(comparison.a.label).toBe("mock:model-a");
    expect(comparison.passRate.delta).toBeCloseTo(-0.25);
    expect(comparison.latencyP50Ms).toEqual({ a: 100, b: 50, delta: -50 });
  });
});

describe("formatting", () => {
  const plain = createStyle(false);

  it("aligns table columns, ignoring ANSI codes", () => {
    const colored = createStyle(true);
    const lines = renderTable(
      ["A", "B"],
      [
        [colored.green("PASS"), "1"],
        ["ERROR", "22"],
      ],
      ["left", "right"],
    );
    expect(lines.map((line) => stripVTControlCharacters(line))).toEqual([
      "A       B",
      "PASS    1",
      "ERROR  22",
    ]);
  });

  it("prints failures under their case and a summary", () => {
    const text = formatRunReport(
      report("m", [
        result("good", "pass"),
        result("bad", "fail", {
          assertions: [
            { type: "numeric", label: "total ≈ 165", status: "fail", message: "got 85" },
          ],
        }),
        result("down", "error", { error: "Timed out after 20 ms", attempts: 3 }),
      ]),
      plain,
    );
    expect(text).toContain("llm-evals · mock:m · 3 cases");
    expect(text).toContain("✗ total ≈ 165: got 85");
    expect(text).toContain("! Timed out after 20 ms");
    expect(text).toContain("3x");
    expect(text).toContain("Pass rate  33.3%  (1 passed · 1 failed · 1 errors)");
  });

  it("prints a comparison", () => {
    const a = report("a", [result("x", "fail")]);
    const b = report("b", [result("x", "pass")]);
    const text = formatComparison(compareReports(a, b), plain);
    expect(text).toContain("s/x   FAIL  PASS  fixed");
    expect(text).toContain("Pass rate    0.0% → 100.0%  (+100.0 pp)");
    expect(text).toContain("1 fixed · 0 regressed · 0 unchanged");
  });
});
