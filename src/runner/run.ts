import { evaluateAssertion, type AssertionResult, type JudgeClient } from "../assertions/index.js";
import { errorMessage } from "../errors.js";
import { parseJsonOutput, type JsonParseResult } from "../json-output.js";
import { costUsd, lookupPrice, type ModelPrice } from "../pricing.js";
import { buildSummary, type Summary } from "../report/summary.js";
import { renderPrompt, type EvalCase, type Suite } from "../suite.js";
import type { CompletionRequest, CompletionResponse, Provider, TokenUsage } from "../types.js";
import { mapWithConcurrency } from "./pool.js";
import { withRetry, type BackoffOptions } from "./retry.js";
import { withTimeout } from "./timeout.js";

export type CaseStatus = "pass" | "fail" | "error";

export interface CaseResult {
  suite: string;
  id: string;
  description?: string;
  tags: string[];
  status: CaseStatus;
  input: string;
  output: string | null;
  assertions: AssertionResult[];
  /** Duration of the successful attempt, in ms. `null` when every attempt failed. */
  latencyMs: number | null;
  attempts: number;
  usage: TokenUsage | null;
  /** Cost of the model call in USD; `null` when the price is unknown or the call failed. */
  costUsd: number | null;
  /** Cost of judge calls for this case, in USD. */
  judgeCostUsd: number | null;
  /** Model reported by the API, which can differ from the requested alias. */
  servedModel?: string;
  stopReason?: string;
  error?: string;
}

export interface EvalReport {
  version: 1;
  startedAt: string;
  durationMs: number;
  provider: { name: string; model: string };
  judge?: { name: string; model: string };
  options: { concurrency: number; retries: number; timeoutMs: number; tags: string[] };
  summary: Summary;
  cases: CaseResult[];
}

export interface RunOptions {
  provider: Provider;
  /** Enables `judge` assertions. Without it they are reported as skipped. */
  judge?: Provider;
  /** Max cases in flight. Default 4. */
  concurrency?: number;
  /** Retries per call after the first attempt. Default 2. */
  retries?: number;
  /** Per-attempt timeout in ms. Default 60 000. */
  timeoutMs?: number;
  backoff?: Partial<BackoffOptions>;
  /** Only run cases that have at least one of these tags. */
  tags?: readonly string[];
  /** Price override for the provider model (defaults to the built-in table). */
  price?: ModelPrice;
  judgePrice?: ModelPrice;
  /** Called after each case, e.g. to render progress. */
  onCaseComplete?: (result: CaseResult, progress: { done: number; total: number }) => void;
}

const DEFAULTS = { concurrency: 4, retries: 2, timeoutMs: 60_000 } as const;
const DEFAULT_BACKOFF: BackoffOptions = { baseDelayMs: 500, maxDelayMs: 8_000, factor: 2 };

interface Job {
  suite: Suite;
  testCase: EvalCase;
}

/** Runs every case of every suite and returns a JSON-serializable report. */
export async function runEvals(suites: readonly Suite[], options: RunOptions): Promise<EvalReport> {
  const concurrency = options.concurrency ?? DEFAULTS.concurrency;
  const retries = options.retries ?? DEFAULTS.retries;
  const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
  const backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
  const tags = options.tags ?? [];
  const price = options.price ?? lookupPrice(options.provider.model);

  /** One logical call: per-attempt timeout, retried with backoff, timed per attempt. */
  const call = (provider: Provider, request: CompletionRequest) =>
    withRetry(
      async () => {
        const started = performance.now();
        const response = await withTimeout(
          (signal) => provider.complete({ ...request, signal }),
          timeoutMs,
        );
        return { response, latencyMs: performance.now() - started };
      },
      { retries, ...backoff },
    );

  const judgeProvider = options.judge;
  const judgePrice = judgeProvider && (options.judgePrice ?? lookupPrice(judgeProvider.model));
  const judge: JudgeClient | undefined = judgeProvider && {
    complete: async (request) => {
      const result = await call(judgeProvider, request);
      if (!result.ok) throw result.error;
      return result.value.response;
    },
    costOf: (response: CompletionResponse) => costUsd(response.usage, judgePrice),
  };

  const jobs: Job[] = suites.flatMap((suite) =>
    suite.cases
      .filter((testCase) => tags.length === 0 || testCase.tags.some((tag) => tags.includes(tag)))
      .map((testCase) => ({ suite, testCase })),
  );

  const startedAt = new Date();
  const started = performance.now();
  let done = 0;

  const cases = await mapWithConcurrency(jobs, concurrency, async ({ suite, testCase }) => {
    const base = {
      suite: suite.name,
      id: testCase.id,
      ...(testCase.description === undefined ? {} : { description: testCase.description }),
      tags: testCase.tags,
      input: testCase.input,
    };

    const result = await call(options.provider, {
      prompt: renderPrompt(suite, testCase),
      ...(suite.system === undefined ? {} : { system: suite.system }),
      ...(suite.maxTokens === undefined ? {} : { maxTokens: suite.maxTokens }),
      metadata: { caseId: testCase.id, purpose: "generate" },
    });

    let caseResult: CaseResult;
    if (!result.ok) {
      caseResult = {
        ...base,
        status: "error",
        output: null,
        assertions: [],
        latencyMs: null,
        attempts: result.attempts,
        usage: null,
        costUsd: null,
        judgeCostUsd: null,
        error: errorMessage(result.error),
      };
    } else {
      const { response, latencyMs } = result.value;
      let parsed: JsonParseResult | undefined;
      const context = {
        output: response.text,
        testCase,
        json: () => (parsed ??= parseJsonOutput(response.text)),
        judge,
      };

      const assertions: AssertionResult[] = [];
      for (const assertion of [...suite.expect, ...testCase.expect]) {
        assertions.push(await evaluateAssertion(assertion, context));
      }

      const judgeCosts = assertions.flatMap((a) => (a.costUsd === undefined ? [] : [a.costUsd]));
      caseResult = {
        ...base,
        status: assertions.some((a) => a.status === "fail") ? "fail" : "pass",
        output: response.text,
        assertions,
        latencyMs: Math.round(latencyMs),
        attempts: result.attempts,
        usage: response.usage,
        costUsd: costUsd(response.usage, price),
        judgeCostUsd:
          judgeCosts.length === 0 || judgeCosts.includes(null)
            ? null
            : judgeCosts.reduce<number>((sum, cost) => sum + (cost ?? 0), 0),
        servedModel: response.model,
        ...(response.stopReason === undefined ? {} : { stopReason: response.stopReason }),
      };
    }

    done += 1;
    options.onCaseComplete?.(caseResult, { done, total: jobs.length });
    return caseResult;
  });

  return {
    version: 1,
    startedAt: startedAt.toISOString(),
    durationMs: Math.round(performance.now() - started),
    provider: { name: options.provider.name, model: options.provider.model },
    ...(judgeProvider ? { judge: { name: judgeProvider.name, model: judgeProvider.model } } : {}),
    options: { concurrency, retries, timeoutMs, tags: [...tags] },
    summary: buildSummary(cases),
    cases,
  };
}
