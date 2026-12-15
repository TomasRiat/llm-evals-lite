import { z } from "zod";
import { ConfigError } from "./errors.js";
import { isStandardSchema, type StandardSchemaV1 } from "./standard-schema.js";
import { renderTemplate } from "./template.js";

const label = z.string().min(1).optional();

/**
 * A schema for structured output: any Standard Schema validator (a zod schema in TS
 * suites) or a plain JSON Schema object (in JSON suites), converted with `z.fromJSONSchema`.
 */
const SchemaLike = z
  .custom<StandardSchemaV1 | Record<string, unknown>>(
    (value) => isStandardSchema(value) || (typeof value === "object" && value !== null),
    { error: "Expected a zod schema or a JSON Schema object" },
  )
  .transform((value, ctx): StandardSchemaV1 => {
    if (isStandardSchema(value)) return value;
    try {
      return z.fromJSONSchema(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: `Invalid JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
      });
      return z.never();
    }
  });

const isValidRegex = (source: string, flags?: string): boolean => {
  try {
    new RegExp(source, flags);
    return true;
  } catch {
    return false;
  }
};

const ContainsAssertion = z.strictObject({
  type: z.literal("contains"),
  value: z.string().min(1),
  ignoreCase: z.boolean().optional(),
  label,
});

const NotContainsAssertion = z.strictObject({
  type: z.literal("notContains"),
  value: z.string().min(1),
  ignoreCase: z.boolean().optional(),
  label,
});

const RegexAssertion = z
  .strictObject({
    type: z.literal("regex"),
    pattern: z.string().min(1),
    flags: z.string().optional(),
    label,
  })
  .refine((a) => isValidRegex(a.pattern, a.flags), { error: "Invalid regular expression" });

const JsonAssertion = z.strictObject({
  type: z.literal("json"),
  schema: SchemaLike.optional(),
  label,
});

const NumericAssertion = z
  .strictObject({
    type: z.literal("numeric"),
    /** Dot path into the JSON output, e.g. `total` or `items.0.quantity`. */
    path: z.string().min(1).optional(),
    /** Regex whose first capture group holds the number, for plain-text output. */
    pattern: z.string().min(1).optional(),
    expected: z.number(),
    /** Absolute tolerance. Defaults to 0 (exact match). */
    tolerance: z.number().nonnegative().optional(),
    /** Tolerance as a fraction of `expected`, e.g. 0.01 for 1 %. The larger tolerance wins. */
    relativeTolerance: z.number().nonnegative().optional(),
    label,
  })
  .refine((a) => (a.path === undefined) !== (a.pattern === undefined), {
    error: "Numeric assertions need exactly one of `path` or `pattern`",
  })
  .refine((a) => a.pattern === undefined || isValidRegex(a.pattern), {
    error: "Invalid regular expression",
  });

const JudgeAssertion = z.strictObject({
  type: z.literal("judge"),
  /** What a good answer looks like, in plain language. */
  rubric: z.string().min(1),
  /** Minimum score in [0, 1] to pass. Defaults to 0.7. */
  threshold: z.number().min(0).max(1).optional(),
  label,
});

export const AssertionSchema = z.discriminatedUnion("type", [
  ContainsAssertion,
  NotContainsAssertion,
  RegexAssertion,
  JsonAssertion,
  NumericAssertion,
  JudgeAssertion,
]);

export const CaseSchema = z.strictObject({
  id: z.string().regex(/^[\w.-]+$/, "Use letters, digits, '.', '_' or '-'"),
  description: z.string().optional(),
  /** Rendered into the suite prompt as `{{input}}`. */
  input: z.string(),
  /** Extra template variables, available as `{{name}}`. */
  vars: z.record(z.string(), z.string()).default({}),
  tags: z.array(z.string().min(1)).default([]),
  /** Expectations for this case, checked after the suite-level ones. */
  expect: z.array(AssertionSchema).default([]),
});

export const SuiteSchema = z
  .strictObject({
    $schema: z.string().optional(),
    name: z.string().min(1),
    description: z.string().optional(),
    system: z.string().optional(),
    /** User prompt template. Defaults to the raw case input. */
    prompt: z.string().default("{{input}}"),
    maxTokens: z.number().int().positive().optional(),
    /** Expectations applied to every case. */
    expect: z.array(AssertionSchema).default([]),
    cases: z.array(CaseSchema).min(1),
  })
  .superRefine((suite, ctx) => {
    const seen = new Set<string>();
    suite.cases.forEach((testCase, index) => {
      if (seen.has(testCase.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", index, "id"],
          message: `Duplicate case id "${testCase.id}"`,
        });
      }
      seen.add(testCase.id);

      if (suite.expect.length + testCase.expect.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", index, "expect"],
          message: "Case has no expectations (add `expect` to the case or the suite)",
        });
      }

      try {
        renderTemplate(suite.prompt, { ...testCase.vars, input: testCase.input });
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", index],
          message: error instanceof Error ? error.message : String(error),
        });
      }
    });
  });

/** What you write in a suite file. */
export type SuiteInput = z.input<typeof SuiteSchema>;
/** A validated suite with defaults applied. */
export type Suite = z.output<typeof SuiteSchema>;
export type EvalCase = z.output<typeof CaseSchema>;
export type Assertion = z.output<typeof AssertionSchema>;
export type AssertionType = Assertion["type"];

/** Identity helper that gives TS suite files full type checking and autocompletion. */
export function defineSuite(suite: SuiteInput): SuiteInput {
  return suite;
}

/** Validates raw suite data. Throws a `ConfigError` listing every problem found. */
export function parseSuite(data: unknown, source = "suite"): Suite {
  const result = SuiteSchema.safeParse(data);
  if (!result.success) {
    throw new ConfigError(`Invalid suite in ${source}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function renderPrompt(suite: Suite, testCase: EvalCase): string {
  return renderTemplate(suite.prompt, { ...testCase.vars, input: testCase.input });
}
