import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ConfigError, errorMessage } from "../errors.js";
import type { EvalReport } from "../runner/run.js";

/** Structural check for reports read from disk: enough to compare them safely. */
const ReportShape = z.looseObject({
  version: z.literal(1),
  provider: z.looseObject({ name: z.string(), model: z.string() }),
  summary: z.looseObject({
    passRate: z.number(),
    costUsd: z.number().nullable(),
    latencyMs: z.looseObject({ p50: z.number() }).nullable(),
  }),
  cases: z.array(
    z.looseObject({
      suite: z.string(),
      id: z.string(),
      status: z.enum(["pass", "fail", "error"]),
    }),
  ),
});

export async function readReport(file: string): Promise<EvalReport> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`Cannot read report ${file}: ${errorMessage(error)}`);
  }
  const result = ReportShape.safeParse(data);
  if (!result.success) {
    throw new ConfigError(`${file} is not an llm-evals report:\n${z.prettifyError(result.error)}`);
  }
  return data as EvalReport;
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
