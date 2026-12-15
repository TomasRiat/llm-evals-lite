import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenAIProvider, DEFAULT_OPENAI_MODEL } from "../src/providers/openai.js";

const sdk = vi.hoisted(() => {
  class APIError extends Error {
    readonly status: number | undefined;
    constructor(status: number | undefined, message: string) {
      super(message);
      this.status = status;
    }
  }
  class APIConnectionError extends APIError {}
  const create = vi.fn();
  const clientOptions: unknown[] = [];
  class OpenAI {
    chat = { completions: { create } };
    constructor(options: unknown) {
      clientOptions.push(options);
    }
  }
  return { APIError, APIConnectionError, OpenAI, create, clientOptions };
});

vi.mock("openai", () => ({
  default: sdk.OpenAI,
  APIError: sdk.APIError,
  APIConnectionError: sdk.APIConnectionError,
}));

describe("createOpenAIProvider", () => {
  beforeEach(() => {
    sdk.create.mockReset();
    sdk.clientOptions.length = 0;
  });

  it("maps the request to Chat Completions and the response back", async () => {
    sdk.create.mockResolvedValue({
      model: "gpt-4o-mini-2024-07-18",
      choices: [{ message: { content: "Total: 165" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 50, completion_tokens: 8 },
    });
    const provider = createOpenAIProvider({
      baseURL: "http://localhost:11434/v1",
      temperature: 0,
    });

    const response = await provider.complete({ system: "Be brief.", prompt: "Sum it." });

    expect(provider.model).toBe(DEFAULT_OPENAI_MODEL);
    expect(sdk.clientOptions[0]).toEqual({ maxRetries: 0, baseURL: "http://localhost:11434/v1" });
    expect(sdk.create).toHaveBeenCalledWith(
      {
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "Sum it." },
        ],
        max_completion_tokens: 4096,
        temperature: 0,
      },
      undefined,
    );
    expect(response).toEqual({
      text: "Total: 165",
      model: "gpt-4o-mini-2024-07-18",
      usage: { inputTokens: 50, outputTokens: 8 },
      stopReason: "stop",
    });
  });

  it("normalizes server errors as retryable", async () => {
    sdk.create.mockRejectedValue(new sdk.APIError(503, "unavailable"));
    await expect(createOpenAIProvider().complete({ prompt: "hi" })).rejects.toMatchObject({
      name: "ProviderError",
      provider: "openai",
      retryable: true,
      status: 503,
    });
  });
});
