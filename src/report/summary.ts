import type { CaseResult } from "../runner/run.js";

export interface TagSummary {
  total: number;
  passed: number;
  passRate: number;
}

export interface Summary {
  total: number;
  passed: number;
  failed: number;
  errored: number;
  /** passed / total, in [0, 1]. Errors count as not passed. */
  passRate: number;
  /** Assertions that could not run, e.g. `judge` without a judge provider. */
  skippedAssertions: number;
  /** Sum of known model costs in USD; `null` when no case has a known price. */
  costUsd: number | null;
  judgeCostUsd: number | null;
  /** Latency over cases that got a response. `null` when none did. */
  latencyMs: { p50: number; p95: number; mean: number } | null;
  tokens: { input: number; output: number };
  byTag: Record<string, TagSummary>;
}

/** Nearest-rank percentile over an ascending array. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

const sumKnown = (values: readonly (number | null)[]) => {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0);
};

export function buildSummary(cases: readonly CaseResult[]): Summary {
  const count = (status: CaseResult["status"]) => cases.filter((c) => c.status === status).length;
  const passed = count("pass");
  const latencies = cases
    .map((c) => c.latencyMs)
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b);

  const byTag: Record<string, TagSummary> = {};
  for (const testCase of cases) {
    for (const tag of testCase.tags) {
      const entry = (byTag[tag] ??= { total: 0, passed: 0, passRate: 0 });
      entry.total += 1;
      if (testCase.status === "pass") entry.passed += 1;
      entry.passRate = entry.passed / entry.total;
    }
  }

  return {
    total: cases.length,
    passed,
    failed: count("fail"),
    errored: count("error"),
    passRate: cases.length === 0 ? 0 : passed / cases.length,
    skippedAssertions: cases.reduce(
      (n, c) => n + c.assertions.filter((a) => a.status === "skip").length,
      0,
    ),
    costUsd: sumKnown(cases.filter((c) => c.usage !== null).map((c) => c.costUsd)),
    judgeCostUsd: sumKnown(cases.map((c) => c.judgeCostUsd)),
    latencyMs:
      latencies.length === 0
        ? null
        : {
            p50: percentile(latencies, 50),
            p95: percentile(latencies, 95),
            mean: Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length),
          },
    tokens: {
      input: cases.reduce((n, c) => n + (c.usage?.inputTokens ?? 0), 0),
      output: cases.reduce((n, c) => n + (c.usage?.outputTokens ?? 0), 0),
    },
    byTag,
  };
}
