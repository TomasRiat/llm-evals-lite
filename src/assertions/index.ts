import type { Assertion } from "../suite.js";
import { checkJson } from "./json.js";
import { checkJudge } from "./judge.js";
import { checkNumeric } from "./numeric.js";
import { checkContains, checkRegex } from "./text.js";
import type { AssertionContext, AssertionResult } from "./types.js";

export type { AssertionContext, AssertionResult, AssertionStatus, JudgeClient } from "./types.js";

export async function evaluateAssertion(
  assertion: Assertion,
  ctx: AssertionContext,
): Promise<AssertionResult> {
  switch (assertion.type) {
    case "contains":
    case "notContains":
      return checkContains(assertion, ctx);
    case "regex":
      return checkRegex(assertion, ctx);
    case "json":
      return checkJson(assertion, ctx);
    case "numeric":
      return checkNumeric(assertion, ctx);
    case "judge":
      return checkJudge(assertion, ctx);
  }
}
