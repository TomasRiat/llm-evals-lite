import type OpenAI from "openai";
import type * as OpenAISdk from "openai";
import type { CompletionRequest, CompletionResponse, Provider } from "../types.js";
import { missingSdkError, toProviderError } from "./sdk-errors.js";

export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

export interface OpenAIProviderOptions {
  model?: string;
  /** Defaults to `OPENAI_API_KEY`. */
  apiKey?: string;
  /** Point at any OpenAI-compatible endpoint (gateways, local servers). */
  baseURL?: string;
  maxTokens?: number;
  temperature?: number;
}

const DEFAULT_MAX_TOKENS = 4_096;

/**
 * Provider backed by the official `openai` SDK (Chat Completions API).
 * The SDK is imported lazily and its built-in retries are disabled.
 */
export function createOpenAIProvider(options: OpenAIProviderOptions = {}): Provider {
  const model = options.model ?? DEFAULT_OPENAI_MODEL;
  let sdk: Promise<{ client: OpenAI; module: typeof OpenAISdk }> | undefined;

  const load = () =>
    (sdk ??= import("openai").then(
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
        throw missingSdkError("openai", "openai", error);
      },
    ));

  return {
    name: "openai",
    model,
    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      const { client, module } = await load();
      try {
        const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
        if (request.system !== undefined)
          messages.push({ role: "system", content: request.system });
        messages.push({ role: "user", content: request.prompt });

        const completion = await client.chat.completions.create(
          {
            model,
            messages,
            max_completion_tokens: request.maxTokens ?? options.maxTokens ?? DEFAULT_MAX_TOKENS,
            ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
          },
          request.signal ? { signal: request.signal } : undefined,
        );

        const choice = completion.choices[0];
        return {
          text: choice?.message.content ?? "",
          model: completion.model,
          usage: {
            inputTokens: completion.usage?.prompt_tokens ?? 0,
            outputTokens: completion.usage?.completion_tokens ?? 0,
          },
          ...(choice ? { stopReason: choice.finish_reason } : {}),
        };
      } catch (error) {
        throw toProviderError("openai", error, module);
      }
    },
  };
}
