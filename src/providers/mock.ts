import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ConfigError, errorMessage, ProviderError } from "../errors.js";
import type { ModelPrice } from "../pricing.js";
import type { CompletionRequest, CompletionResponse, Provider, TokenUsage } from "../types.js";

export interface MockRule {
  /** Only match requests for this case id. */
  caseId?: string;
  /** Only match model calls (`generate`) or judge calls (`judge`). */
  purpose?: "generate" | "judge";
  /** Only match prompts (system + user) that match this regular expression. */
  match?: string;
  response: string;
  /** Simulated latency, honoring timeouts. */
  latencyMs?: number;
  /** Reported token usage. Defaults to an estimate of ~4 characters per token. */
  usage?: TokenUsage;
  /** Fail this many times with a retryable error before answering (tests backoff). */
  failTimes?: number;
}

export type MockResponder = (request: CompletionRequest) => string | Promise<string>;

export interface MockProviderOptions {
  model?: string;
  rules?: readonly MockRule[];
  /** Fallback when no rule matches. Without it, an unmatched request is an error. */
  respond?: MockResponder;
}

const estimateTokens = (text: string) => Math.ceil(text.length / 4);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Deterministic provider for tests, demos and CI. Answers from an ordered list of rules
 * (first match wins), so the same suite always produces the same output.
 */
export class MockProvider implements Provider {
  readonly name = "mock";
  readonly model: string;
  readonly calls: CompletionRequest[] = [];
  readonly #rules: readonly MockRule[];
  readonly #respond: MockResponder | undefined;
  readonly #failures = new Map<MockRule, number>();

  constructor(options: MockProviderOptions = {}) {
    this.model = options.model ?? "mock";
    this.#rules = options.rules ?? [];
    this.#respond = options.respond;
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    this.calls.push(request);
    const rule = this.#rules.find((candidate) => matches(candidate, request));

    if (!rule) {
      if (!this.#respond) {
        const purpose = request.metadata?.purpose ?? "generate";
        const caseId = request.metadata?.caseId ?? "unknown";
        throw new ProviderError("mock", `No mock ${purpose} response for case "${caseId}"`, {
          retryable: false,
        });
      }
      const text = await this.#respond(request);
      return this.#response(text, request);
    }

    if (rule.latencyMs) await sleep(rule.latencyMs, request.signal);

    const failed = this.#failures.get(rule) ?? 0;
    if (failed < (rule.failTimes ?? 0)) {
      this.#failures.set(rule, failed + 1);
      throw new ProviderError("mock", "Simulated transient failure (503)", {
        retryable: true,
        status: 503,
      });
    }
    return this.#response(rule.response, request, rule.usage);
  }

  #response(text: string, request: CompletionRequest, usage?: TokenUsage): CompletionResponse {
    return {
      text,
      model: this.model,
      usage: usage ?? {
        inputTokens: estimateTokens((request.system ?? "") + request.prompt),
        outputTokens: estimateTokens(text),
      },
      stopReason: "end_turn",
    };
  }
}

function matches(rule: MockRule, request: CompletionRequest): boolean {
  const purpose = request.metadata?.purpose ?? "generate";
  if ((rule.purpose ?? "generate") !== purpose) return false;
  if (rule.caseId !== undefined && rule.caseId !== request.metadata?.caseId) return false;
  if (rule.match !== undefined) {
    return new RegExp(rule.match).test(`${request.system ?? ""}\n${request.prompt}`);
  }
  return true;
}

const MockFixtureSchema = z.strictObject({
  $schema: z.string().optional(),
  /** Model name shown in reports, e.g. to simulate a specific model. */
  model: z.string().min(1).optional(),
  /** Simulated price, so demos show realistic cost figures. */
  price: z.strictObject({ inputPerMTok: z.number(), outputPerMTok: z.number() }).optional(),
  rules: z.array(
    z.strictObject({
      caseId: z.string().optional(),
      purpose: z.enum(["generate", "judge"]).optional(),
      match: z.string().optional(),
      response: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]),
      latencyMs: z.number().int().nonnegative().optional(),
      usage: z.strictObject({ inputTokens: z.number(), outputTokens: z.number() }).optional(),
      failTimes: z.number().int().nonnegative().optional(),
    }),
  ),
});

export interface MockFixture {
  model?: string;
  price?: ModelPrice;
  rules: MockRule[];
}

/**
 * Reads a JSON fixture for `MockProvider`. `response` may be a string or a JSON value;
 * JSON values are serialized, which keeps fixtures for structured output readable.
 */
export async function loadMockFixture(file: string): Promise<MockFixture> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`Cannot read mock fixture ${file}: ${errorMessage(error)}`);
  }
  const result = MockFixtureSchema.safeParse(data);
  if (!result.success) {
    throw new ConfigError(`Invalid mock fixture ${file}:\n${z.prettifyError(result.error)}`);
  }

  const { model, price, rules } = result.data;
  return {
    ...(model === undefined ? {} : { model }),
    ...(price === undefined ? {} : { price }),
    rules: rules.map(({ response, ...rule }) => {
      const mapped: MockRule = {
        response: typeof response === "string" ? response : JSON.stringify(response, null, 2),
      };
      if (rule.caseId !== undefined) mapped.caseId = rule.caseId;
      if (rule.purpose !== undefined) mapped.purpose = rule.purpose;
      if (rule.match !== undefined) mapped.match = rule.match;
      if (rule.latencyMs !== undefined) mapped.latencyMs = rule.latencyMs;
      if (rule.usage !== undefined) mapped.usage = rule.usage;
      if (rule.failTimes !== undefined) mapped.failTimes = rule.failTimes;
      return mapped;
    }),
  };
}
