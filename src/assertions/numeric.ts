import { getPath } from "../json-output.js";
import type { Assertion } from "../suite.js";
import type { AssertionContext, AssertionResult } from "./types.js";

type NumericAssertion = Extract<Assertion, { type: "numeric" }>;

type Extracted = { ok: true; value: number } | { ok: false; error: string };

/** Accepts numbers and numeric strings such as "1,250.50" or "$ 99". */
function toNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[^\d.eE+-]/g, "");
  if (cleaned === "") return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : undefined;
}

function extract(assertion: NumericAssertion, ctx: AssertionContext): Extracted {
  if (assertion.path !== undefined) {
    const parsed = ctx.json();
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const raw = getPath(parsed.value, assertion.path);
    if (raw === undefined) return { ok: false, error: `Path "${assertion.path}" not found` };
    const value = toNumber(raw);
    return value === undefined
      ? { ok: false, error: `"${assertion.path}" is ${JSON.stringify(raw)}, not a number` }
      : { ok: true, value };
  }

  const match = new RegExp(assertion.pattern ?? "").exec(ctx.output);
  const raw = match?.[1] ?? match?.[0];
  if (raw === undefined) return { ok: false, error: `Pattern /${assertion.pattern}/ not found` };
  const value = toNumber(raw);
  return value === undefined
    ? { ok: false, error: `Matched "${raw}", which is not a number` }
    : { ok: true, value };
}

export function allowedDelta(assertion: NumericAssertion): number {
  const absolute = assertion.tolerance ?? 0;
  const relative = (assertion.relativeTolerance ?? 0) * Math.abs(assertion.expected);
  return Math.max(absolute, relative);
}

export function checkNumeric(assertion: NumericAssertion, ctx: AssertionContext): AssertionResult {
  const delta = allowedDelta(assertion);
  const target = assertion.path ?? "number";
  const label =
    assertion.label ?? `${target} ≈ ${assertion.expected}${delta > 0 ? ` (±${delta})` : ""}`;

  const extracted = extract(assertion, ctx);
  if (!extracted.ok) return { type: "numeric", label, status: "fail", message: extracted.error };

  const diff = Math.abs(extracted.value - assertion.expected);
  // A tiny epsilon keeps 0.1 + 0.2 style float noise from failing exact comparisons.
  if (diff <= delta + 1e-9) return { type: "numeric", label, status: "pass" };
  return {
    type: "numeric",
    label,
    status: "fail",
    message: `got ${extracted.value} (off by ${+diff.toFixed(6)})`,
  };
}
