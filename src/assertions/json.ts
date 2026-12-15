import type { Assertion } from "../suite.js";
import type { StandardSchemaV1 } from "../standard-schema.js";
import type { AssertionContext, AssertionResult } from "./types.js";

type JsonAssertion = Extract<Assertion, { type: "json" }>;

const MAX_ISSUES = 3;

function formatIssue(issue: StandardSchemaV1.Issue): string {
  const path = (issue.path ?? [])
    .map((segment) => String(typeof segment === "object" ? segment.key : segment))
    .join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

export async function checkJson(
  assertion: JsonAssertion,
  ctx: AssertionContext,
): Promise<AssertionResult> {
  const label = assertion.label ?? (assertion.schema ? "json matches schema" : "valid json");
  const parsed = ctx.json();
  if (!parsed.ok) return { type: "json", label, status: "fail", message: parsed.error };
  if (!assertion.schema) return { type: "json", label, status: "pass" };

  const result = await assertion.schema["~standard"].validate(parsed.value);
  if (!result.issues) return { type: "json", label, status: "pass" };

  const shown = result.issues.slice(0, MAX_ISSUES).map(formatIssue);
  const more = result.issues.length - shown.length;
  return {
    type: "json",
    label,
    status: "fail",
    message: shown.join("; ") + (more > 0 ? ` (+${more} more)` : ""),
  };
}
