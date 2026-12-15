import type { CaseStatus, EvalReport } from "../runner/run.js";

export type CaseChange = "fixed" | "regressed" | "unchanged" | "added" | "removed";

export interface CaseComparison {
  key: string;
  a: CaseStatus | null;
  b: CaseStatus | null;
  change: CaseChange;
}

export interface Delta {
  a: number | null;
  b: number | null;
  /** b - a, or `null` when either side is unknown. */
  delta: number | null;
}

export interface Comparison {
  a: { label: string };
  b: { label: string };
  cases: CaseComparison[];
  counts: Record<CaseChange, number>;
  passRate: Delta;
  costUsd: Delta;
  latencyP50Ms: Delta;
}

const delta = (a: number | null, b: number | null): Delta => ({
  a,
  b,
  delta: a === null || b === null ? null : b - a,
});

function classify(a: CaseStatus | null, b: CaseStatus | null): CaseChange {
  if (a === null) return "added";
  if (b === null) return "removed";
  if (a !== "pass" && b === "pass") return "fixed";
  if (a === "pass" && b !== "pass") return "regressed";
  return "unchanged";
}

export const reportLabel = (report: EvalReport) =>
  `${report.provider.name}:${report.provider.model}`;

/**
 * Compares two reports case by case (matched on `suite/id`). Use it to compare two
 * models on the same suites, or the same model before and after a prompt change.
 */
export function compareReports(
  a: EvalReport,
  b: EvalReport,
  labels: { a?: string; b?: string } = {},
): Comparison {
  const key = (c: { suite: string; id: string }) => `${c.suite}/${c.id}`;
  const statusA = new Map(a.cases.map((c) => [key(c), c.status]));
  const statusB = new Map(b.cases.map((c) => [key(c), c.status]));
  const keys = [...new Set([...statusA.keys(), ...statusB.keys()])];

  const cases = keys.map((k) => {
    const sa = statusA.get(k) ?? null;
    const sb = statusB.get(k) ?? null;
    return { key: k, a: sa, b: sb, change: classify(sa, sb) };
  });

  const counts: Record<CaseChange, number> = {
    fixed: 0,
    regressed: 0,
    unchanged: 0,
    added: 0,
    removed: 0,
  };
  for (const c of cases) counts[c.change] += 1;

  return {
    a: { label: labels.a ?? reportLabel(a) },
    b: { label: labels.b ?? reportLabel(b) },
    cases,
    counts,
    passRate: delta(a.summary.passRate, b.summary.passRate),
    costUsd: delta(a.summary.costUsd, b.summary.costUsd),
    latencyP50Ms: delta(a.summary.latencyMs?.p50 ?? null, b.summary.latencyMs?.p50 ?? null),
  };
}
