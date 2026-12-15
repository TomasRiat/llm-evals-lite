import type Anthropic from "@anthropic-ai/sdk";
import type * as AnthropicSdk from "@anthropic-ai/sdk";
import type { CompletionRequest, CompletionResponse, Provider } from "../types.js";
import { missingSdkError, toProviderError } from "./sdk-errors.js";

/** Default Claude model. Override with `model` or `--model`. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";

export interface AnthropicProviderOptions {
  model?: string;
  /** Defaults to the SDK's credential chain (`ANTHROPIC_API_KEY`, `ant auth login`, ...). */
  apiKey?: string;
  baseURL?: string;
  /** Default output budget. Thinking tokens count against it, so keep it generous. */
  maxTokens?: number;
  /** Optional `output_config.effort` (low | medium | high | xhigh | max). */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

const DEFAULT_MAX_TOKENS = 16_000;

/**
 * Provider backed by the official `@anthropic-ai/sdk` Messages API.
 * The SDK is imported lazily, so it is only required when this provider is used.
 * SDK retries are disabled: the runner owns retries, backoff and timeouts.
 */
export function createAnthropicProvider(options: AnthropicProviderOptions = {}): Provider {
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  let sdk: Promise<{ client: Anthropic; module: typeof AnthropicSdk }> | undefined;

  const load = () =>
    (sdk ??= import("@anthropic-ai/sdk").then(
      (module) => ({
        module,
        client: new module.default({
          maxRetries: 0,
          ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
          ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
        }),
      }),
      (error: unknown) => {
        sdk = undefined;
        throw missingSdkError("anthropic", "@anthropic-ai/sdk", error);
      },
    ));

  return {
    name: "anthropic",
    model,
    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      const { client, module } = await load();
      try {
        const message = await client.messages.create(
          {
            model,
            max_tokens: request.maxTokens ?? options.maxTokens ?? DEFAULT_MAX_TOKENS,
            messages: [{ role: "user", content: request.prompt }],
            ...(request.system === undefined ? {} : { system: request.system }),
            ...(options.effort === undefined ? {} : { output_config: { effort: options.effort } }),
          },
          request.signal ? { signal: request.signal } : undefined,
        );

        const text = message.content
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("");
        const usage = message.usage;
        return {
          text,
          model: message.model,
          usage: {
            inputTokens:
              usage.input_tokens +
              (usage.cache_creation_input_tokens ?? 0) +
              (usage.cache_read_input_tokens ?? 0),
            outputTokens: usage.output_tokens,
          },
          ...(message.stop_reason === null ? {} : { stopReason: message.stop_reason }),
        };
      } catch (error) {
        throw toProviderError("anthropic", error, module);
      }
    },
  };
}
