import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/errors.js";
import { renderTemplate } from "../src/template.js";

describe("renderTemplate", () => {
  it("replaces placeholders, with or without inner spaces", () => {
    expect(renderTemplate("Hi {{name}}, {{ input }}!", { name: "Ana", input: "welcome" })).toBe(
      "Hi Ana, welcome!",
    );
  });

  it("leaves text without placeholders untouched", () => {
    expect(renderTemplate("no vars here", {})).toBe("no vars here");
  });

  it("throws on unknown variables instead of rendering an empty string", () => {
    expect(() => renderTemplate("{{missing}}", {})).toThrow(ConfigError);
  });
});
