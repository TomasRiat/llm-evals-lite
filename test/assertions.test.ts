import { describe, expect, it } from "vitest";
import { z } from "zod";
import { evaluateAssertion, type JudgeClient } from "../src/assertions/index.js";
import { MockProvider } from "../src/providers/mock.js";
import { costUsd } from "../src/pricing.js";
import { AssertionSchema } from "../src/suite.js";
import type { CompletionRequest } from "../src/types.js";
import { makeContext } from "./helpers.js";

const check = (raw: unknown, output: string, judge?: JudgeClient) =>
  evaluateAssertion(AssertionSchema.parse(raw), makeContext(output, { judge }));

describe("text assertions", () => {
  it("contains / notContains, optionally ignoring case", async () => {
    expect((await check({ type: "contains", value: "Maria" }, "Hi Maria")).status).toBe("pass");
    expect((await check({ type: "contains", value: "maria" }, "Hi Maria")).status).toBe("fail");
    expect(
      (await check({ type: "contains", value: "maria", ignoreCase: true }, "Hi Maria")).status,
    ).toBe("pass");
    const notContains = await check({ type: "notContains", value: "As an AI" }, "As an AI, I");
    expect(notContains).toMatchObject({ status: "fail", label: 'notContains "As an AI"' });
  });

  it("regex with flags", async () => {
    expect(
      (await check({ type: "regex", pattern: "^total", flags: "im" }, "x\nTOTAL")).status,
    ).toBe("pass");
    expect((await check({ type: "regex", pattern: "^\\d+$" }, "12a")).status).toBe("fail");
  });
});

describe("json assertion", () => {
  const schema = z.object({ total: z.number(), items: z.array(z.string()).min(1) });

  it("passes for valid JSON without a schema", async () => {
    expect((await check({ type: "json" }, '{"a":1}')).status).toBe("pass");
    expect((await check({ type: "json" }, "nope")).message).toBe("Output is not valid JSON");
  });

  it("validates against a zod schema and reports issue paths", async () => {
    expect((await check({ type: "json", schema }, '{"total": 1, "items": ["a"]}')).status).toBe(
      "pass",
    );
    const result = await check({ type: "json", schema }, '{"total": "1", "items": []}');
    expect(result.status).toBe("fail");
    expect(result.message).toContain("total:");
    expect(result.message).toContain("items:");
  });
});

describe("numeric assertion", () => {
  const output = '{"total": 165.004, "items": [{"qty": "6"}], "note": "n/a"}';

  it("compares a JSON path with absolute tolerance", async () => {
    expect(
      (await check({ type: "numeric", path: "total", expected: 165, tolerance: 0.01 }, output))
        .status,
    ).toBe("pass");
    const exact = await check({ type: "numeric", path: "total", expected: 165 }, output);
    expect(exact).toMatchObject({ status: "fail", message: "got 165.004 (off by 0.004)" });
  });

  it("supports relative tolerance and numeric strings", async () => {
    expect(
      (
        await check(
          { type: "numeric", path: "total", expected: 166, relativeTolerance: 0.01 },
          output,
        )
      ).status,
    ).toBe("pass");
    expect(
      (await check({ type: "numeric", path: "items.0.qty", expected: 6 }, output)).status,
    ).toBe("pass");
  });

  it("tolerates float noise on exact comparisons", async () => {
    expect(
      (await check({ type: "numeric", path: "x", expected: 0.3 }, '{"x": 0.30000000000000004}'))
        .status,
    ).toBe("pass");
  });

  it("extracts numbers from text with a capture group", async () => {
    const text = "Total: $1,250.50 (taxes included)";
    expect(
      (await check({ type: "numeric", pattern: "Total:\\s*([$\\d,.]+)", expected: 1250.5 }, text))
        .status,
    ).toBe("pass");
  });

  it("explains missing and non-numeric values", async () => {
    expect((await check({ type: "numeric", path: "missing", expected: 1 }, output)).message).toBe(
      'Path "missing" not found',
    );
    expect((await check({ type: "numeric", path: "note", expected: 1 }, output)).message).toBe(
      '"note" is "n/a", not a number',
    );
    expect((await check({ type: "numeric", path: "total", expected: 1 }, "no json")).message).toBe(
      "Output is not valid JSON",
    );
  });
});

describe("judge assertion", () => {
  const judgeFrom = (respond: (request: CompletionRequest) => string): JudgeClient => {
    const provider = new MockProvider({ respond });
    return {
      complete: (request) => provider.complete(request),
      costOf: (response) => costUsd(response.usage, { inputPerMTok: 1, outputPerMTok: 1 }),
    };
  };
  const rubric = { type: "judge", rubric: "Mentions the total." };

  it("is skipped without a judge", async () => {
    expect((await check(rubric, "Total 5")).status).toBe("skip");
  });

  it("passes when the score reaches the threshold and records cost", async () => {
    let prompt = "";
    const judge = judgeFrom((request) => {
      prompt = request.prompt;
      return '{"score": 0.8, "reason": "Total is stated."}';
    });
    const result = await check(rubric, "Total 5", judge);
    expect(result).toMatchObject({ status: "pass", score: 0.8 });
    expect(result.costUsd).toBeGreaterThan(0);
    expect(prompt).toContain("<rubric>\nMentions the total.\n</rubric>");
    expect(prompt).toContain("<response>\nTotal 5\n</response>");
  });

  it("fails below the threshold", async () => {
    const judge = judgeFrom(() => '{"score": 0.6, "reason": "Vague."}');
    expect((await check({ ...rubric, threshold: 0.7 }, "x", judge)).status).toBe("fail");
    expect((await check({ ...rubric, threshold: 0.5 }, "x", judge)).status).toBe("pass");
  });

  it("fails on unreadable verdicts and judge errors", async () => {
    const garbled = await check(
      rubric,
      "x",
      judgeFrom(() => "Looks good to me!"),
    );
    expect(garbled.message).toMatch(/unreadable verdict/);
    const failing: JudgeClient = {
      complete: () => Promise.reject(new Error("boom")),
      costOf: () => null,
    };
    expect((await check(rubric, "x", failing)).message).toBe("Judge failed: boom");
  });
});

describe("failure messages", () => {
  it("show a single-line, truncated preview of the output", async () => {
    const output = `{\n  "customer": "Ana Silva",\n  "items": [${'"x", '.repeat(20)}"y"]\n}`;
    const result = await check({ type: "regex", pattern: '"total":\\s*null' }, output);
    expect(result.message).not.toContain("\n");
    expect(result.message).toMatch(/…"$/);
  });
});
