import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { ConfigError, errorMessage } from "../errors.js";
import { loadSuites } from "../load.js";
import type { ModelPrice } from "../pricing.js";
import { createProvider, parseProviderSpec, type ProviderSpec } from "../providers/index.js";
import { loadMockFixture, type MockFixture } from "../providers/mock.js";
import { compareReports } from "../report/compare.js";
import { createStyle, formatComparison, formatPercent, formatRunReport } from "../report/format.js";
import { readReport, writeJson } from "../report/io.js";
import { runEvals, type EvalReport } from "../runner/run.js";
import type { Suite } from "../suite.js";

export interface OutputStream {
  write(chunk: string): unknown;
  isTTY?: boolean;
}

export interface CliIo {
  stdout: OutputStream;
  stderr: OutputStream;
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
}

/** Exit codes: 0 ok, 1 quality gate failed, 2 usage, configuration or runtime error. */
export const EXIT = { ok: 0, failed: 1, error: 2 } as const;

const HELP = `llm-evals: a tiny, provider-agnostic eval runner for LLM tasks

Usage
  llm-evals run <suites...> --provider <name[:model]> [options]
  llm-evals compare <report-a.json> <report-b.json> [--fail-on-regression]
  llm-evals compare <suites...> --a <name[:model]> --b <name[:model]> [options]

Suites are .json, .ts or .js files (quote globs: "evals/*.json").
Providers: anthropic, openai, mock.

Run options
  -p, --provider <spec>       Provider, optionally with a model: anthropic:claude-sonnet-5-5
  -m, --model <id>            Model id (overrides the one in --provider)
      --mock <file>           Response fixture for the mock provider
      --judge <spec>          Provider for "judge" assertions (skipped when absent)
      --concurrency <n>       Cases in flight (default 4)
      --retries <n>           Retries per call with exponential backoff (default 2)
      --timeout <ms>          Timeout per attempt (default 60000)
      --tag <tag>             Only run cases with this tag (repeatable)
      --price <in,out>        USD per 1M input,output tokens for the model
      --min-pass-rate <0..1>  Exit with code 1 below this pass rate (default 1)
  -o, --out <file>            Write the JSON report (compare: the comparison)
      --no-color              Disable colors (NO_COLOR is honored too)

Compare options
      --a <spec>, --b <spec>  Run the suites on two providers/models and compare
      --fail-on-regression    Exit with code 1 if any case passed in A and not in B

Exit codes: 0 ok, 1 quality gate failed, 2 usage, configuration or runtime error.`;

const OPTIONS = {
  provider: { type: "string", short: "p" },
  model: { type: "string", short: "m" },
  mock: { type: "string" },
  judge: { type: "string" },
  concurrency: { type: "string" },
  retries: { type: "string" },
  timeout: { type: "string" },
  tag: { type: "string", multiple: true },
  price: { type: "string" },
  "min-pass-rate": { type: "string" },
  out: { type: "string", short: "o" },
  a: { type: "string" },
  b: { type: "string" },
  "fail-on-regression": { type: "boolean" },
  "no-color": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} satisfies ParseArgsConfig["options"];

type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>
>["values"];

function readVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

function numberOption(
  name: string,
  raw: string | undefined,
  { min, max, integer }: { min: number; max?: number; integer?: boolean },
): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  const valid =
    raw.trim() !== "" &&
    Number.isFinite(value) &&
    value >= min &&
    (max === undefined || value <= max) &&
    (!integer || Number.isInteger(value));
  if (!valid) {
    const range = max === undefined ? `>= ${min}` : `between ${min} and ${max}`;
    throw new ConfigError(`--${name} must be ${integer ? "an integer " : "a number "}${range}`);
  }
  return value;
}

function parsePrice(raw: string | undefined): ModelPrice | undefined {
  if (raw === undefined) return undefined;
  const parts = raw.split(",").map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new ConfigError('--price must look like "2,10" (USD per 1M input,output tokens)');
  }
  return { inputPerMTok: parts[0] ?? 0, outputPerMTok: parts[1] ?? 0 };
}

class Cli {
  readonly #io: CliIo;
  readonly #values: Values;
  readonly #color: boolean;

  constructor(io: CliIo, values: Values) {
    this.#io = io;
    this.#values = values;
    const forced = io.env.FORCE_COLOR !== undefined && io.env.FORCE_COLOR !== "0";
    this.#color =
      !values["no-color"] &&
      (forced || (io.stdout.isTTY === true && io.env.NO_COLOR === undefined));
  }

  out(text: string) {
    this.#io.stdout.write(`${text}\n`);
  }

  err(text: string) {
    this.#io.stderr.write(`${text}\n`);
  }

  get style() {
    return createStyle(this.#color);
  }

  resolve(file: string) {
    return path.resolve(this.#io.cwd, file);
  }

  async #mockFixture(specs: readonly ProviderSpec[]): Promise<MockFixture | undefined> {
    if (!specs.some((spec) => spec.name === "mock")) return undefined;
    const file = this.#values.mock;
    if (file === undefined) {
      throw new ConfigError("The mock provider needs a response fixture: --mock <file.json>");
    }
    return loadMockFixture(this.resolve(file));
  }

  async #execute(suites: readonly Suite[], spec: ProviderSpec): Promise<EvalReport> {
    const v = this.#values;
    const judgeSpec = v.judge === undefined ? undefined : parseProviderSpec(v.judge);
    const mock = await this.#mockFixture(judgeSpec ? [spec, judgeSpec] : [spec]);
    const price = parsePrice(v.price) ?? (spec.name === "mock" ? mock?.price : undefined);
    const judgePrice = judgeSpec?.name === "mock" ? mock?.price : undefined;
    const concurrency = numberOption("concurrency", v.concurrency, { min: 1, integer: true });
    const retries = numberOption("retries", v.retries, { min: 0, max: 10, integer: true });
    const timeoutMs = numberOption("timeout", v.timeout, { min: 1, integer: true });

    const showProgress = this.#io.stderr.isTTY === true;
    const report = await runEvals(suites, {
      provider: createProvider(spec, mock ? { mock } : {}),
      ...(judgeSpec ? { judge: createProvider(judgeSpec, mock ? { mock } : {}) } : {}),
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(retries === undefined ? {} : { retries }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(v.tag ? { tags: v.tag } : {}),
      ...(price ? { price } : {}),
      ...(judgePrice ? { judgePrice } : {}),
      ...(showProgress
        ? {
            onCaseComplete: (_result, { done, total }) => {
              this.#io.stderr.write(`\r  ${spec.name}:${spec.model ?? "default"} ${done}/${total}`);
              if (done === total) this.#io.stderr.write("\r\u001b[2K");
            },
          }
        : {}),
    });

    if (report.summary.total === 0) {
      throw new ConfigError(`No cases match --tag ${(v.tag ?? []).join(", ")}`);
    }
    return report;
  }

  async run(patterns: readonly string[]): Promise<number> {
    const v = this.#values;
    if (patterns.length === 0) throw new ConfigError("Pass at least one suite file or glob");
    if (v.provider === undefined) {
      throw new ConfigError("Choose a provider with --provider (anthropic, openai or mock)");
    }
    const minPassRate = numberOption("min-pass-rate", v["min-pass-rate"], { min: 0, max: 1 }) ?? 1;
    const spec = parseProviderSpec(v.provider);
    if (v.model !== undefined) spec.model = v.model;

    const suites = await loadSuites(patterns, this.#io.cwd);
    const report = await this.#execute(suites, spec);
    this.out(formatRunReport(report, this.style));

    if (v.out !== undefined) {
      await writeJson(this.resolve(v.out), report);
      this.out(this.style.dim(`\n  Report written to ${v.out}`));
    }
    if (report.summary.passRate < minPassRate) {
      this.err(
        this.style.red(
          `\nPass rate ${formatPercent(report.summary.passRate)} is below --min-pass-rate ${formatPercent(minPassRate)}`,
        ),
      );
      return EXIT.failed;
    }
    return EXIT.ok;
  }

  async compare(positionals: readonly string[]): Promise<number> {
    const v = this.#values;
    let a: EvalReport;
    let b: EvalReport;
    let labels: { a?: string; b?: string } = {};

    if (v.a !== undefined || v.b !== undefined) {
      if (v.a === undefined || v.b === undefined) throw new ConfigError("Pass both --a and --b");
      if (positionals.length === 0) throw new ConfigError("Pass the suites to run");
      const suites = await loadSuites(positionals, this.#io.cwd);
      a = await this.#execute(suites, parseProviderSpec(v.a));
      b = await this.#execute(suites, parseProviderSpec(v.b));
    } else {
      if (positionals.length !== 2) {
        throw new ConfigError("compare needs two report files, or suites with --a and --b");
      }
      const [fileA = "", fileB = ""] = positionals;
      a = await readReport(this.resolve(fileA));
      b = await readReport(this.resolve(fileB));
      labels = { a: `${fileA} (${a.provider.model})`, b: `${fileB} (${b.provider.model})` };
    }

    const comparison = compareReports(a, b, labels);
    this.out(formatComparison(comparison, this.style));
    if (v.out !== undefined) {
      await writeJson(this.resolve(v.out), { comparison, reports: { a, b } });
      this.out(this.style.dim(`\n  Comparison written to ${v.out}`));
    }
    if (v["fail-on-regression"] && comparison.counts.regressed > 0) {
      this.err(this.style.red(`\n${comparison.counts.regressed} case(s) regressed`));
      return EXIT.failed;
    }
    return EXIT.ok;
  }
}

/** Runs the CLI and resolves to an exit code. Never calls `process.exit`, so it is testable. */
export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    io.stderr.write(`${errorMessage(error)}\n\nRun "llm-evals --help" for usage.\n`);
    return EXIT.error;
  }

  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.version) {
    io.stdout.write(`${readVersion()}\n`);
    return EXIT.ok;
  }
  if (values.help || command === undefined || command === "help") {
    io.stdout.write(`${HELP}\n`);
    return command === undefined && !values.help ? EXIT.error : EXIT.ok;
  }

  const cli = new Cli(io, values);
  try {
    if (command === "run") return await cli.run(rest);
    if (command === "compare") return await cli.compare(rest);
    throw new ConfigError(`Unknown command "${command}". Expected "run" or "compare".`);
  } catch (error) {
    cli.err(cli.style.red(`Error: ${errorMessage(error)}`));
    return EXIT.error;
  }
}
