import type { CompletionRequest, CompletionResponse } from "../types.js";
import type { AssertionType, EvalCase } from "../suite.js";
import type { JsonParseResult } from "../json-output.js";

export type AssertionStatus = "pass" | "fail" | "skip";

export interface AssertionResult {
  type: AssertionType;
  label: string;
  status: AssertionStatus;
  /** Why it failed or was skipped, or the judge's reasoning. */
  message?: string;
  /** Judge score in [0, 1]. */
  score?: number;
  /** Judge call cost in USD (`null` when the judge model has no known price). */
  costUsd?: number | null;
}

/** Calls the judge model with retries and timeout already applied by the runner. */
export interface JudgeClient {
  complete(request: CompletionRequest): Promise<CompletionResponse>;
  costOf(response: CompletionResponse): number | null;
}

export interface AssertionContext {
  output: string;
  testCase: EvalCase;
  /** Lazily parsed JSON output, shared by every assertion of a case. */
  json(): JsonParseResult;
  judge?: JudgeClient | undefined;
}
