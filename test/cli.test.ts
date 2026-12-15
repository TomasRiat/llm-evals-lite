import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import type { EvalReport } from "../src/runner/run.js";
import { captureIo } from "./helpers.js";

const SUITES = "examples/quote-extraction/*.eval.*";
const BASELINE = "examples/quote-extraction/mock/baseline.json";
const CANDIDATE = "examples/quote-extraction/mock/candidate.json";

describe("llm-evals run", () => {
  it("runs the example with the mock provider and writes a report", async () => {
    const out = path.join(await mkdtemp(path.join(tmpdir(), "llm-evals-")), "report.json");
    const { io, stdout } = captureIo();
    const code = await main(
      [
        "run",
        SUITES,
        "--provider",
        "mock",
        "--mock",
        BASELINE,
        "--judge",
        "mock",
        "--min-pass-rate",
        "0.8",
        "--out",
        out,
      ],
      io,
    );

    expect(code).toBe(0);
    expect(stdout()).toContain("quote-extraction/cleaning-discount");
    expect(stdout()).toContain("Pass rate  85.7%");

    const report = JSON.parse(await readFile(out, "utf8")) as EvalReport;
    expect(report.summary).toMatchObject({ total: 7, passed: 6, failed: 1 });
    expect(report.provider).toEqual({ name: "mock", model: "mock-large" });
    expect(report.summary.costUsd).toBeGreaterThan(0);
  });

  it("exits with 1 when the pass rate is below the gate", async () => {
    const { io, stderr } = captureIo();
    const code = await main(["run", SUITES, "--provider", "mock", "--mock", BASELINE], io);
    expect(code).toBe(1);
    expect(stderr()).toContain("Pass rate 85.7% is below --min-pass-rate 100.0%");
  });

  it("filters by tag", async () => {
    const { io, stdout } = captureIo();
    const code = await main(["run", SUITES, "-p", "mock", "--mock", BASELINE, "--tag", "es"], io);
    expect(code).toBe(0);
    expect(stdout()).toContain("2 cases");
  });

  it.each([
    [["run", SUITES], "Choose a provider"],
    [["run", "--provider", "mock"], "Pass at least one suite"],
    [["run", SUITES, "--provider", "mock"], "--mock <file.json>"],
    [["run", SUITES, "--provider", "gemini"], 'Unknown provider "gemini"'],
    [
      ["run", SUITES, "-p", "mock", "--mock", BASELINE, "--concurrency", "0"],
      "--concurrency must be",
    ],
    [["run", SUITES, "-p", "mock", "--mock", BASELINE, "--price", "abc"], "--price must look like"],
    [["run", SUITES, "-p", "mock", "--mock", BASELINE, "--tag", "nope"], "No cases match"],
    [["run", "missing/*.json", "-p", "mock"], "No suite files match"],
    [["deploy"], 'Unknown command "deploy"'],
    [["run", "--bogus"], "Unknown option"],
  ])("exits with 2 on bad input: %j", async (argv, message) => {
    const { io, stderr } = captureIo();
    expect(await main(argv, io)).toBe(2);
    expect(stderr()).toContain(message);
  });

  it("prints help and version", async () => {
    const help = captureIo();
    expect(await main(["--help"], help.io)).toBe(0);
    expect(help.stdout()).toContain("llm-evals run <suites...>");

    const version = captureIo();
    expect(await main(["--version"], version.io)).toBe(0);
    expect(version.stdout()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("llm-evals compare", () => {
  it("compares two report files and can fail on regressions", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "llm-evals-"));
    const a = path.join(dir, "a.json");
    const b = path.join(dir, "b.json");
    const quiet = captureIo();
    await main(
      ["run", SUITES, "-p", "mock", "--mock", BASELINE, "--min-pass-rate", "0", "-o", a],
      quiet.io,
    );
    await main(
      ["run", SUITES, "-p", "mock", "--mock", CANDIDATE, "--min-pass-rate", "0", "-o", b],
      quiet.io,
    );

    const { io, stdout } = captureIo();
    expect(await main(["compare", a, b], io)).toBe(0);
    expect(stdout()).toContain("quote-extraction/roof-no-price");
    expect(stdout()).toContain("1 fixed · 1 regressed · 5 unchanged");

    const gated = captureIo();
    expect(await main(["compare", a, b, "--fail-on-regression"], gated.io)).toBe(1);
    expect(gated.stderr()).toContain("1 case(s) regressed");
  });

  it("runs suites on two providers and compares them", async () => {
    const { io, stdout } = captureIo();
    const code = await main(
      ["compare", SUITES, "--a", "mock:model-a", "--b", "mock:model-b", "--mock", BASELINE],
      io,
    );
    expect(code).toBe(0);
    expect(stdout()).toContain("A  mock:model-a");
    expect(stdout()).toContain("0 fixed · 0 regressed · 7 unchanged");
  });

  it("validates its inputs", async () => {
    const one = captureIo();
    expect(await main(["compare", "only-one.json"], one.io)).toBe(2);
    const half = captureIo();
    expect(await main(["compare", SUITES, "--a", "mock"], half.io)).toBe(2);
    expect(half.stderr()).toContain("Pass both --a and --b");
    const notReport = captureIo();
    expect(await main(["compare", BASELINE, BASELINE], notReport.io)).toBe(2);
    expect(notReport.stderr()).toContain("is not an llm-evals report");
  });
});
