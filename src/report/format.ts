import { stripVTControlCharacters } from "node:util";
import type { CaseResult, EvalReport } from "../runner/run.js";
import type { CaseChange, Comparison } from "./compare.js";

export interface Style {
  bold(text: string): string;
  dim(text: string): string;
  green(text: string): string;
  red(text: string): string;
  yellow(text: string): string;
}

const ansi = (open: number, close: number) => (text: string) =>
  `\u001b[${open}m${text}\u001b[${close}m`;

export function createStyle(enabled: boolean): Style {
  if (!enabled) {
    const plain = (text: string) => text;
    return { bold: plain, dim: plain, green: plain, red: plain, yellow: plain };
  }
  return {
    bold: ansi(1, 22),
    dim: ansi(2, 22),
    green: ansi(32, 39),
    red: ansi(31, 39),
    yellow: ansi(33, 39),
  };
}

const visibleLength = (text: string) => stripVTControlCharacters(text).length;

type Align = "left" | "right";

/** Renders rows as aligned columns. Cells may contain ANSI colors. */
export function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  align: readonly Align[] = [],
): string[] {
  const widths = headers.map((header, column) =>
    Math.max(visibleLength(header), ...rows.map((row) => visibleLength(row[column] ?? ""))),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => {
        const padding = " ".repeat((widths[column] ?? 0) - visibleLength(cell));
        return align[column] === "right" ? padding + cell : cell + padding;
      })
      .join("  ")
      .trimEnd();
  return [line(headers), ...rows.map(line)];
}

export const formatPercent = (rate: number) => `${(rate * 100).toFixed(1)}%`;

export function formatUsd(value: number | null): string {
  if (value === null) return "—";
  if (value === 0) return "$0.00";
  return `$${value.toFixed(Math.abs(value) < 0.01 ? 5 : 4)}`;
}

export const formatMs = (value: number | null) => (value === null ? "—" : `${value} ms`);

const formatInt = (value: number) => value.toLocaleString("en-US");

function statusCell(status: CaseResult["status"], style: Style): string {
  if (status === "pass") return style.green("PASS");
  if (status === "fail") return style.red("FAIL");
  return style.yellow("ERROR");
}

/** Console report for a run: one row per case, failure details, then a summary. */
export function formatRunReport(report: EvalReport, style: Style): string {
  const { summary } = report;
  const judge = report.judge ? ` · judge ${report.judge.name}:${report.judge.model}` : "";
  const out: string[] = [
    style.bold(`llm-evals · ${report.provider.name}:${report.provider.model}`) +
      style.dim(` · ${summary.total} cases · ${(report.durationMs / 1000).toFixed(1)} s${judge}`),
    "",
  ];

  const rows: string[][] = [];
  const details = new Map<number, string[]>();
  report.cases.forEach((testCase, index) => {
    const counted = testCase.assertions.filter((a) => a.status !== "skip");
    const passed = counted.filter((a) => a.status === "pass").length;
    const skipped = testCase.assertions.length - counted.length;
    rows.push([
      statusCell(testCase.status, style),
      `${testCase.suite}/${testCase.id}`,
      style.dim(testCase.tags.join(",")),
      testCase.status === "error"
        ? "—"
        : `${passed}/${counted.length}${skipped ? style.dim(` +${skipped} skip`) : ""}`,
      formatMs(testCase.latencyMs),
      formatUsd(testCase.costUsd),
      testCase.attempts > 1 ? style.yellow(`${testCase.attempts}x`) : "",
    ]);

    const lines: string[] = [];
    if (testCase.error) lines.push(style.yellow(`! ${testCase.error}`));
    for (const assertion of testCase.assertions) {
      if (assertion.status === "fail") {
        lines.push(style.red(`✗ ${assertion.label}: ${assertion.message ?? "failed"}`));
      }
    }
    if (lines.length > 0) details.set(index, lines);
  });

  const table = renderTable(
    ["RESULT", "CASE", "TAGS", "CHECKS", "LATENCY", "COST", "TRIES"],
    rows,
    ["left", "left", "left", "right", "right", "right", "right"],
  );
  out.push(`  ${style.dim(table[0] ?? "")}`);
  table.slice(1).forEach((row, index) => {
    out.push(`  ${row}`);
    for (const line of details.get(index) ?? []) out.push(`          ${line}`);
  });

  const latency = summary.latencyMs
    ? `p50 ${formatMs(summary.latencyMs.p50)} · p95 ${formatMs(summary.latencyMs.p95)} · mean ${formatMs(summary.latencyMs.mean)}`
    : "—";
  const judgeCost =
    summary.judgeCostUsd === null ? "" : ` + ${formatUsd(summary.judgeCostUsd)} judge`;
  const rate = formatPercent(summary.passRate);
  const tags = Object.entries(summary.byTag)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, t]) => `${tag} ${t.passed}/${t.total}`)
    .join(" · ");

  out.push(
    "",
    `  Pass rate  ${summary.passed === summary.total ? style.green(rate) : style.red(rate)}  ` +
      style.dim(
        `(${summary.passed} passed · ${summary.failed} failed · ${summary.errored} errors)`,
      ),
    `  Cost       ${formatUsd(summary.costUsd)} model${judgeCost}`,
    `  Latency    ${latency}`,
    `  Tokens     ${formatInt(summary.tokens.input)} in · ${formatInt(summary.tokens.output)} out`,
  );
  if (tags) out.push(`  By tag     ${tags}`);
  if (summary.skippedAssertions > 0) {
    out.push(style.yellow(`  Skipped    ${summary.skippedAssertions} assertion(s), see CHECKS`));
  }
  return out.join("\n");
}

function changeCell(change: CaseChange, style: Style): string {
  switch (change) {
    case "fixed":
      return style.green("fixed");
    case "regressed":
      return style.red("regressed");
    case "unchanged":
      return style.dim("=");
    default:
      return style.yellow(change);
  }
}

function signed(value: number | null, format: (n: number) => string): string {
  if (value === null) return "";
  return value > 0 ? `+${format(value)}` : value < 0 ? `-${format(-value)}` : `±${format(0)}`;
}

/** Console report for `compare`. */
export function formatComparison(comparison: Comparison, style: Style): string {
  const status = (value: CaseResult["status"] | null) =>
    value === null ? style.dim("—") : statusCell(value, style);
  const table = renderTable(
    ["CASE", "A", "B", "CHANGE"],
    comparison.cases.map((c) => [c.key, status(c.a), status(c.b), changeCell(c.change, style)]),
  );
  const { passRate, costUsd, latencyP50Ms, counts } = comparison;
  const pct = (n: number | null) => (n === null ? "—" : formatPercent(n));

  return [
    style.bold("llm-evals compare"),
    `  A  ${comparison.a.label}`,
    `  B  ${comparison.b.label}`,
    "",
    `  ${style.dim(table[0] ?? "")}`,
    ...table.slice(1).map((row) => `  ${row}`),
    "",
    `  Pass rate    ${pct(passRate.a)} → ${pct(passRate.b)}  ` +
      style.dim(`(${signed(passRate.delta, (n) => `${(n * 100).toFixed(1)} pp`)})`),
    `  Cost         ${formatUsd(costUsd.a)} → ${formatUsd(costUsd.b)}  ` +
      style.dim(`(${signed(costUsd.delta, (n) => formatUsd(n))})`),
    `  Latency p50  ${formatMs(latencyP50Ms.a)} → ${formatMs(latencyP50Ms.b)}  ` +
      style.dim(`(${signed(latencyP50Ms.delta, (n) => `${n} ms`)})`),
    `  Changes      ${style.green(`${counts.fixed} fixed`)} · ${style.red(`${counts.regressed} regressed`)} · ${counts.unchanged} unchanged` +
      (counts.added + counts.removed > 0
        ? ` · ${counts.added} added · ${counts.removed} removed`
        : ""),
  ].join("\n");
}
