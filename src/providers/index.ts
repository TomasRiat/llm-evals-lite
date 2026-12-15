import { ConfigError } from "../errors.js";
import type { Provider } from "../types.js";
import { createAnthropicProvider } from "./anthropic.js";
import { MockProvider, type MockFixture } from "./mock.js";
import { createOpenAIProvider } from "./openai.js";

export const PROVIDER_NAMES = ["anthropic", "openai", "mock"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export interface ProviderSpec {
  name: ProviderName;
  model?: string;
}

/** Parses `anthropic`, `openai:gpt-4o-mini` or `anthropic:claude-sonnet-5-5`. */
export function parseProviderSpec(spec: string): ProviderSpec {
  const separator = spec.indexOf(":");
  const name = separator === -1 ? spec : spec.slice(0, separator);
  const model = separator === -1 ? undefined : spec.slice(separator + 1);
  if (!PROVIDER_NAMES.includes(name as ProviderName)) {
    throw new ConfigError(
      `Unknown provider "${name}". Expected one of: ${PROVIDER_NAMES.join(", ")}`,
    );
  }
  if (model === "") throw new ConfigError(`Missing model after "${name}:"`);
  return { name: name as ProviderName, ...(model === undefined ? {} : { model }) };
}

export interface CreateProviderOptions {
  /** Rules for the mock provider. */
  mock?: MockFixture;
}

export function createProvider(spec: ProviderSpec, options: CreateProviderOptions = {}): Provider {
  const model = spec.model === undefined ? {} : { model: spec.model };
  switch (spec.name) {
    case "anthropic":
      return createAnthropicProvider(model);
    case "openai":
      return createOpenAIProvider(model);
    case "mock": {
      const mockModel = spec.model ?? options.mock?.model;
      return new MockProvider({
        rules: options.mock?.rules ?? [],
        ...(mockModel === undefined ? {} : { model: mockModel }),
      });
    }
  }
}
