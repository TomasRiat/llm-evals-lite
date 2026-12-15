import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "../src/errors.js";
import { createAnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "../src/providers/anthropic.js";

// A stand-in for the SDK: no network, and we can inspect what the adapter sends.
const sdk = vi.hoisted(() => {
  class APIError extends Error {
    readonly status: number | undefined;
    readonly headers: Headers | undefined;
    constructor(status: number | undefined, message: string, headers?: Headers) {
      super(message);
      this.status = status;
      this.headers = headers;
    }
  }
  class APIConnectionError extends APIError {
    constructor() {
      super(undefined, "Connection error.");
    }
  }
  const create = vi.fn();
  const clientOptions: unknown[] = [];
  class Anthropic {
    messages = { create };
    constructor(options: unknown) {
      clientOptions.push(options);
    }
  }
  return { APIError, APIConnectionError, Anthropic, create, clientOptions };
});

vi.mock("@anthropic-ai/sdk", () => ({
  default: sdk.Anthropic,
  APIError: sdk.APIError,
  APIConnectionError: sdk.APIConnectionError,
}));

const message = {
  model: "claude-sonnet-5-5",
  stop_reason: "end_turn",
  content: [
    { type: "thinking", thinking: "" },
    { type: "text", text: '{"total": ' },
    { type: "text", text: "165}" },
  ],
  usage: {
    input_tokens: 120,
    output_tokens: 30,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: 10,
  },
};

describe("createAnthropicProvider", () => {
  beforeEach(() => {
    sdk.create.mockReset();
    sdk.clientOptions.length = 0;
  });

  it("defaults to a current Claude model", () => {
    expect(DEFAULT_ANTHROPIC_MODEL).toBe("claude-sonnet-5-5");
    expect(createAnthropicProvider().model).toBe("claude-sonnet-5-5");
  });

  it("maps the request and response, joining text blocks", async () => {
    sdk.create.mockResolvedValue(message);
    const signal = new AbortController().signal;
    const provider = createAnthropicProvider({ model: "claude-opus-5-5", effort: "low" });

    const response = await provider.complete({
      system: "Return JSON.",
      prompt: "Quote: faucet 85",
      maxTokens: 2048,
      signal,
    });

    expect(sdk.clientOptions[0]).toEqual({ maxRetries: 0 });
    expect(sdk.create).toHaveBeenCalledWith(
      {
        model: "claude-opus-5-5",
        max_tokens: 2048,
        system: "Return JSON.",
        messages: [{ role: "user", content: "Quote: faucet 85" }],
        output_config: { effort: "low" },
      },
      { signal },
    );
    expect(response).toEqual({
      text: '{"total": 165}',
      model: "claude-sonnet-5-5",
      usage: { inputTokens: 130, outputTokens: 30 },
      stopReason: "end_turn",
    });
  });

  it("omits optional fields that were not set", async () => {
    sdk.create.mockResolvedValue(message);
    await createAnthropicProvider().complete({ prompt: "hi" });
    const [params, requestOptions] = sdk.create.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(params).not.toHaveProperty("system");
    expect(params).not.toHaveProperty("output_config");
    expect(params.max_tokens).toBe(16_000);
    expect(requestOptions).toBeUndefined();
  });

  it("marks rate limits as retryable and reads retry-after", async () => {
    sdk.create.mockRejectedValue(
      new sdk.APIError(429, "rate limited", new Headers({ "retry-after": "3" })),
    );
    const error = await createAnthropicProvider()
      .complete({ prompt: "hi" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ retryable: true, status: 429, retryAfterMs: 3000 });
  });

  it("marks bad requests as final and connection errors as retryable", async () => {
    const provider = createAnthropicProvider();
    sdk.create.mockRejectedValueOnce(new sdk.APIError(400, "invalid request"));
    await expect(provider.complete({ prompt: "hi" })).rejects.toMatchObject({ retryable: false });
    sdk.create.mockRejectedValueOnce(new sdk.APIConnectionError());
    await expect(provider.complete({ prompt: "hi" })).rejects.toMatchObject({ retryable: true });
  });
});
