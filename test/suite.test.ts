import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../src/errors.js";
import { loadSuite, loadSuites, resolveSuitePaths } from "../src/load.js";
import { parseSuite, renderPrompt } from "../src/suite.js";
import { makeSuite } from "./helpers.js";

const examplePath = (file: string) =>
  fileURLToPath(new URL(`../examples/quote-extraction/${file}`, import.meta.url));

describe("parseSuite", () => {
  it("applies defaults", () => {
    const suite = makeSuite();
    expect(suite.prompt).toBe("{{input}}");
    expect(suite.expect).toEqual([]);
    expect(suite.cases[0]).toMatchObject({ tags: [], vars: {} });
  });

  it("renders the prompt with input and vars", () => {
    const suite = makeSuite({
      prompt: "To {{customer}}: {{input}}",
      cases: [
        {
          id: "a",
          input: "hi",
          vars: { customer: "Ana" },
          expect: [{ type: "contains", value: "x" }],
        },
      ],
    });
    expect(renderPrompt(suite, suite.cases[0]!)).toBe("To Ana: hi");
  });

  it("reports every problem with its location", () => {
    const run = () =>
      parseSuite(
        {
          name: "bad",
          prompt: "{{input}} {{missing}}",
          cases: [
            { id: "dup", input: "x", expect: [{ type: "regex", pattern: "(" }] },
            { id: "dup", input: "y" },
          ],
        },
        "bad.json",
      );
    expect(run).toThrow(ConfigError);
    const message = (() => {
      try {
        run();
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(message).toContain("bad.json");
    expect(message).toContain("Invalid regular expression");
    expect(message).toContain('Duplicate case id "dup"');
    expect(message).toContain("Case has no expectations");
    expect(message).toContain('Unknown template variable "{{missing}}"');
  });

  it("rejects unknown keys to catch typos", () => {
    expect(() => parseSuite({ name: "s", cases: [{ id: "a", input: "x", expects: [] }] })).toThrow(
      /expects/,
    );
  });

  it("requires exactly one of path or pattern in numeric assertions", () => {
    const withBoth = {
      name: "s",
      cases: [
        {
          id: "a",
          input: "x",
          expect: [{ type: "numeric", path: "total", pattern: "(\\d+)", expected: 1 }],
        },
      ],
    };
    expect(() => parseSuite(withBoth)).toThrow(/exactly one of `path` or `pattern`/);
  });

  it("accepts zod schemas and converts JSON Schema objects", async () => {
    const fromZod = makeSuite({ expect: [{ type: "json", schema: z.object({ a: z.number() }) }] });
    const fromJsonSchema = makeSuite({
      expect: [
        {
          type: "json",
          schema: {
            type: "object",
            properties: { a: { type: "number" } },
            required: ["a"],
          },
        },
      ],
    });

    for (const suite of [fromZod, fromJsonSchema]) {
      const assertion = suite.expect[0];
      if (assertion?.type !== "json" || !assertion.schema) throw new Error("expected schema");
      const validate = assertion.schema["~standard"].validate;
      expect((await validate({ a: 1 })).issues).toBeUndefined();
      expect((await validate({ a: "1" })).issues).toBeDefined();
    }
  });
});

describe("loading suite files", () => {
  it("loads JSON and TypeScript suites", async () => {
    const json = await loadSuite(examplePath("customer-message.eval.json"));
    const ts = await loadSuite(examplePath("quote-extraction.eval.ts"));
    expect(json.name).toBe("customer-message");
    expect(ts.name).toBe("quote-extraction");
    expect(ts.cases.length).toBeGreaterThan(3);
  });

  it("expands globs relative to cwd", async () => {
    const files = await resolveSuitePaths(["examples/quote-extraction/*.eval.*"]);
    expect(files).toHaveLength(2);
  });

  it("fails loudly when a pattern matches nothing", async () => {
    await expect(resolveSuitePaths(["nope/*.json"])).rejects.toThrow(/No suite files match/);
  });

  it("rejects two suites with the same name", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "llm-evals-"));
    const suite = JSON.stringify({
      name: "same",
      cases: [{ id: "a", input: "x", expect: [{ type: "contains", value: "x" }] }],
    });
    await writeFile(path.join(dir, "one.json"), suite);
    await writeFile(path.join(dir, "two.json"), suite);
    await expect(loadSuites(["*.json"], dir)).rejects.toThrow('Two suites are named "same"');
  });

  it("explains invalid JSON files", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "llm-evals-"));
    await writeFile(path.join(dir, "broken.json"), "{ nope");
    await expect(loadSuite(path.join(dir, "broken.json"))).rejects.toThrow(/is not valid JSON/);
  });

  it("rejects unsupported file types", async () => {
    await expect(loadSuite("suite.yaml")).rejects.toThrow(/Unsupported suite file type/);
  });
});
