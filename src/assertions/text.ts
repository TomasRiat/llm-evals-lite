import type { Assertion } from "../suite.js";
import type { AssertionContext, AssertionResult } from "./types.js";

type ContainsLike = Extract<Assertion, { type: "contains" | "notContains" }>;
type RegexAssertion = Extract<Assertion, { type: "regex" }>;

/** Single-line, truncated view of the output for failure messages. */
const preview = (text: string, max = 60) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export function checkContains(assertion: ContainsLike, ctx: AssertionContext): AssertionResult {
  const haystack = assertion.ignoreCase ? ctx.output.toLowerCase() : ctx.output;
  const needle = assertion.ignoreCase ? assertion.value.toLowerCase() : assertion.value;
  const found = haystack.includes(needle);
  const wanted = assertion.type === "contains";
  const label = assertion.label ?? `${assertion.type} "${preview(assertion.value, 30)}"`;

  if (found === wanted) return { type: assertion.type, label, status: "pass" };
  return {
    type: assertion.type,
    label,
    status: "fail",
    message: wanted
      ? `Expected output to contain "${assertion.value}"`
      : `Expected output not to contain "${assertion.value}"`,
  };
}

export function checkRegex(assertion: RegexAssertion, ctx: AssertionContext): AssertionResult {
  const regex = new RegExp(assertion.pattern, assertion.flags);
  const label = assertion.label ?? `regex /${preview(assertion.pattern, 30)}/`;
  if (regex.test(ctx.output)) return { type: "regex", label, status: "pass" };
  return {
    type: "regex",
    label,
    status: "fail",
    message: `Output does not match /${assertion.pattern}/${assertion.flags ?? ""}: "${preview(ctx.output)}"`,
  };
}
