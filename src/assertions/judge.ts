import { z } from "zod";
import { errorMessage } from "../errors.js";
import { parseJsonOutput } from "../json-output.js";
import type { Assertion } from "../suite.js";
import type { AssertionContext, AssertionResult } from "./types.js";

type JudgeAssertion = Extract<Assertion, { type: "judge" }>;

export const DEFAULT_JUDGE_THRESHOLD = 0.7;

export const JUDGE_SYSTEM_PROMPT = [
  "You are a strict, impartial evaluator.",
  "Grade the RESPONSE only against the RUBRIC, using the TASK INPUT for context.",
  "Return only a JSON object, no prose and no code fence:",
  '{"score": <number from 0 to 1>, "reason": "<one short sentence>"}',
  "1 means the rubric is fully met, 0 means it is not met at all.",
].join("\n");

const Verdict = z.object({
  score: z.number().min(0).max(1),
  reason: z.string(),
});

export function buildJudgePrompt(rubric: string, input: string, output: string): string {
  return [
    `<rubric>\n${rubric}\n</rubric>`,
    `<task_input>\n${input}\n</task_input>`,
    `<response>\n${output}\n</response>`,
  ].join("\n\n");
}

export async function checkJudge(
  assertion: JudgeAssertion,
  ctx: AssertionContext,
): Promise<AssertionResult> {
  const label = assertion.label ?? "judge";
  if (!ctx.judge) {
    return {
      type: "judge",
      label,
      status: "skip",
      message: "No judge provider configured",
    };
  }

  const threshold = assertion.threshold ?? DEFAULT_JUDGE_THRESHOLD;
  let response;
  try {
    response = await ctx.judge.complete({
      system: JUDGE_SYSTEM_PROMPT,
      prompt: buildJudgePrompt(assertion.rubric, ctx.testCase.input, ctx.output),
      maxTokens: 1024,
      metadata: { caseId: ctx.testCase.id, purpose: "judge" },
    });
  } catch (error) {
    return {
      type: "judge",
      label,
      status: "fail",
      message: `Judge failed: ${errorMessage(error)}`,
    };
  }

  const costUsd = ctx.judge.costOf(response);
  const parsed = parseJsonOutput(response.text);
  const verdict = parsed.ok ? Verdict.safeParse(parsed.value) : undefined;
  if (!verdict?.success) {
    return {
      type: "judge",
      label,
      status: "fail",
      message: `Judge returned an unreadable verdict: "${response.text.slice(0, 80)}"`,
      costUsd,
    };
  }

  const { score, reason } = verdict.data;
  return {
    type: "judge",
    label,
    status: score >= threshold ? "pass" : "fail",
    message: `${score.toFixed(2)} (min ${threshold}): ${reason}`,
    score,
    costUsd,
  };
}
