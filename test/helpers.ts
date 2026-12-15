import type { AssertionContext } from "../src/assertions/index.js";
import type { CliIo } from "../src/cli/main.js";
import { parseJsonOutput } from "../src/json-output.js";
import { parseSuite, type Suite, type SuiteInput } from "../src/suite.js";

/** Builds a validated suite with sensible defaults for tests. */
export function makeSuite(overrides: Partial<SuiteInput> = {}): Suite {
  return parseSuite({
    name: "test-suite",
    cases: [{ id: "case-1", input: "hello", expect: [{ type: "contains", value: "hello" }] }],
    ...overrides,
  });
}

export function makeContext(output: string, partial: Partial<AssertionContext> = {}) {
  const testCase = makeSuite().cases[0]!;
  return {
    output,
    testCase,
    json: () => parseJsonOutput(output),
    ...partial,
  } satisfies AssertionContext;
}

export function captureIo(cwd = process.cwd()) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stdout: { write: (chunk: string) => stdout.push(chunk) },
    stderr: { write: (chunk: string) => stderr.push(chunk) },
    cwd,
    env: { NO_COLOR: "1" },
  };
  return { io, stdout: () => stdout.join(""), stderr: () => stderr.join("") };
}
