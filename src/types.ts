/** Token counts reported by a provider for a single completion. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/** Why a request is being made. Lets fixtures and loggers tell model calls from judge calls. */
export type RequestPurpose = "generate" | "judge";

export interface CompletionRequest {
  /** The rendered user prompt. */
  prompt: string;
  /** Optional system prompt. */
  system?: string;
  /** Upper bound for output tokens. Providers fall back to their own default. */
  maxTokens?: number;
  /** Aborted by the runner when the per-attempt timeout fires. */
  signal?: AbortSignal;
  /** Context for deterministic providers and logging. Real providers ignore it. */
  metadata?: {
    caseId?: string;
    purpose: RequestPurpose;
  };
}

export interface CompletionResponse {
  /** Concatenated text output. */
  text: string;
  /** The model that actually served the request, as reported by the API. */
  model: string;
  usage: TokenUsage;
  /** Provider-specific stop reason (`end_turn`, `stop`, `refusal`, ...). */
  stopReason?: string;
}

/**
 * The single seam between the runner and a model vendor.
 * Implement this to plug in any API (local models, gateways, internal services).
 */
export interface Provider {
  /** Short provider id, e.g. `anthropic`, `openai`, `mock`. */
  readonly name: string;
  /** Model id used for requests and price lookup. */
  readonly model: string;
  complete(request: CompletionRequest): Promise<CompletionResponse>;
}
