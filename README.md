# llm-evals-lite

[![CI](https://github.com/TomasRiat/llm-evals-lite/actions/workflows/ci.yml/badge.svg)](https://github.com/TomasRiat/llm-evals-lite/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node >= 22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)

A tiny, provider-agnostic eval runner for LLM tasks. Write test cases in JSON or TypeScript, check the output with deterministic assertions (plus an optional LLM judge), and get a pass rate, cost and latency per case, from a CLI that fails your CI when quality drops.

```bash
llm-evals run "evals/*.json" --provider anthropic --min-pass-rate 0.9
```

## Why

Changing a prompt or swapping a model is a code change, and it deserves a test. The usual options are either a notebook you run by hand or a large framework with its own server, dashboard and config language.

This project sits in between. It grew out of the eval suite for a voice-to-quote app for tradespeople, where every model or prompt change had to answer three questions before shipping:

1. **Did it get worse?** Which cases broke, which ones got fixed.
2. **Is the output still usable?** Valid JSON, the right shape, totals that add up.
3. **What does it cost?** Dollars and milliseconds per case, not just a vibe.

`llm-evals-lite` answers those with about 2,400 lines of strict TypeScript, two runtime dependencies (`zod`, `tinyglobby`) and no hidden state.

## Features

- **Cases as data.** JSON suites for anyone on the team, TypeScript suites when you want real zod schemas and type checking.
- **Deterministic assertions first.** `contains`, `notContains`, `regex`, JSON validated against a schema, and numbers compared with a tolerance (read from a JSON path or a regex).
- **LLM-as-judge, optional.** A rubric graded from 0 to 1 with a threshold. Without a judge provider the assertion is reported as skipped, never silently passed.
- **Any provider.** Adapters for the official Anthropic and OpenAI SDKs (also any OpenAI-compatible endpoint), a deterministic `MockProvider`, and a one-method interface for your own.
- **Production-grade execution.** Bounded concurrency, retries with exponential backoff and jitter (honoring `retry-after`), per-attempt timeouts with `AbortSignal`, cost and latency per case.
- **CI-ready CLI.** Console table, JSON report, non-zero exit code below a pass-rate gate, and `compare` to diff two models or two reports case by case.

## Quickstart

Requires Node.js 22.18 or later (TypeScript suites use Node's built-in type stripping).

```bash
# Not on npm yet: install from GitHub (builds on install)
npm install --save-dev github:TomasRiat/llm-evals-lite

# Then add the SDK of the provider you use (both are optional peer dependencies)
npm install --save-dev @anthropic-ai/sdk   # and/or: openai
```

Try it without any API key, using the bundled example and the mock provider:

```bash
git clone https://github.com/TomasRiat/llm-evals-lite.git
cd llm-evals-lite
npm install
npm run example            # one run, writes reports/baseline.json
npm run example:compare    # two runs + a case-by-case comparison
```

Write your first suite, `evals/greeting.eval.json`:

```json
{
  "name": "greeting",
  "system": "You are a concise support agent.",
  "prompt": "Greet the customer named {{customer}}. {{input}}",
  "cases": [
    {
      "id": "short-greeting",
      "tags": ["smoke"],
      "vars": { "customer": "Maria" },
      "input": "Keep it under 20 words.",
      "expect": [
        { "type": "contains", "value": "Maria" },
        { "type": "notContains", "value": "As an AI", "ignoreCase": true }
      ]
    }
  ]
}
```

Run it against a real model (credentials come from the SDK's usual chain, such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`):

```bash
npx llm-evals run "evals/*.eval.json" --provider anthropic
npx llm-evals run "evals/*.eval.json" --provider openai:gpt-4o-mini --out reports/openai.json
```

## Concepts

| Concept       | What it is                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Suite**     | One task: a system prompt, a prompt template (`{{input}}` plus your own `{{vars}}`), expectations shared by every case, and the cases. A `.json` or `.ts` file. |
| **Case**      | An `input`, optional `vars`, `tags` for slicing results, and `expect`: the assertions that must pass.                                                           |
| **Assertion** | A check on the output. A case passes when no assertion fails. Skipped assertions (a judge with no judge provider) are counted and shown, but do not fail it.    |
| **Provider**  | Anything with `complete(request) → { text, model, usage }`. The runner never talks to a vendor SDK directly.                                                    |
| **Report**    | A JSON document with every case (output, assertion results, attempts, latency, tokens, cost) and a summary with pass rate, percentiles and per-tag breakdown.   |

### Assertions

| `type`        | Checks                                                                       | Example                                                                            |
| ------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `contains`    | The output includes a string (optionally ignoring case).                     | `{ "type": "contains", "value": "Maria" }`                                         |
| `notContains` | The output does not include a string.                                        | `{ "type": "notContains", "value": "As an AI", "ignoreCase": true }`               |
| `regex`       | The output matches a regular expression.                                     | `{ "type": "regex", "pattern": "\"total\":\\s*null" }`                             |
| `json`        | The output parses as JSON and, optionally, fits a schema.                    | `{ "type": "json", "schema": QuoteSchema }`                                        |
| `numeric`     | A number, read from a JSON `path` or a regex `pattern`, is within tolerance. | `{ "type": "numeric", "path": "total", "expected": 165, "tolerance": 0.01 }`       |
| `judge`       | An LLM grades the output against a rubric (score 0 to 1).                    | `{ "type": "judge", "rubric": "Polite and under 3 sentences.", "threshold": 0.7 }` |

Details worth knowing:

- JSON is extracted leniently: the whole output, a fenced ` ```json ` block, or the outermost `{...}` / `[...]`.
- `json.schema` accepts a **zod schema** (or any [Standard Schema](https://standardschema.dev) validator) in TS suites, and a **JSON Schema object** in JSON suites, converted with `z.fromJSONSchema`.
- `numeric` paths support array indexes and length: `items.0.quantity`, `items.length`. Use `tolerance` (absolute) or `relativeTolerance` (fraction of `expected`); the larger one wins.
- Every assertion takes an optional `label` for friendlier output.

### TypeScript suites with zod

```ts
// evals/quote-extraction.eval.ts
import { defineSuite } from "llm-evals-lite";
import { z } from "zod";

const Quote = z.object({
  customer: z.string(),
  items: z.array(
    z.object({ description: z.string(), quantity: z.number(), unitPrice: z.number().nullable() }),
  ),
  total: z.number().nullable(),
});

export default defineSuite({
  name: "quote-extraction",
  system: "Turn the dictated quote into JSON. Never invent prices.",
  expect: [{ type: "json", schema: Quote }],
  cases: [
    {
      id: "plumbing-faucet",
      input:
        "Quote for Maria Lopez: one kitchen faucet at 85, plus two hours of labor at 40 an hour.",
      expect: [{ type: "numeric", path: "total", expected: 165, tolerance: 0.01 }],
    },
  ],
});
```

Suite files are validated with zod when loaded. Typos, duplicate ids, invalid regexes, unknown template variables and cases without expectations are reported together, with their location, before any request is sent.

## Example output

The bundled [`examples/quote-extraction`](examples/quote-extraction) suites turn dictated job quotes (English and Spanish) into line items. They run against two mock fixtures that simulate a larger and a smaller model, so the output below is reproducible with `npm run example:compare`, no API key needed.

```text
llm-evals · mock:mock-large · 7 cases · 1.0 s · judge mock:mock-large

  RESULT  CASE                                TAGS                      CHECKS  LATENCY      COST  TRIES
  PASS    customer-message/message-en         en                           4/4   303 ms  $0.00043
  PASS    customer-message/message-es         es                           4/4   316 ms  $0.00047
  PASS    quote-extraction/plumbing-faucet    plumbing,en                  5/5   420 ms  $0.00108
  PASS    quote-extraction/electrical-panels  electrical,en                3/3   519 ms  $0.00130
  PASS    quote-extraction/painting-es        painting,es                  4/4   464 ms  $0.00108
  PASS    quote-extraction/roof-no-price      roofing,en,hallucination     3/3   381 ms  $0.00082
  FAIL    quote-extraction/cleaning-discount  cleaning,en,discount         2/3   505 ms  $0.00082
          ✗ total ≈ 198 (±0.01): got 220 (off by 22)

  Pass rate  85.7%  (6 passed · 1 failed · 0 errors)
  Cost       $0.00599 model + $0.00065 judge
  Latency    p50 420 ms · p95 519 ms · mean 415 ms
  Tokens     829 in · 433 out
  By tag     cleaning 0/1 · discount 0/1 · electrical 1/1 · en 4/5 · es 2/2 · hallucination 1/1 · painting 1/1 · plumbing 1/1 · roofing 1/1
```

Comparing it with the cheaper candidate shows why a single pass rate is not enough: the number is identical, but one case was fixed and another one regressed (the small model invented a price).

```text
llm-evals compare
  A  reports/baseline.json (mock-large)
  B  reports/candidate.json (mock-small)

  CASE                                A     B     CHANGE
  customer-message/message-en         PASS  PASS  =
  customer-message/message-es         PASS  PASS  =
  quote-extraction/plumbing-faucet    PASS  PASS  =
  quote-extraction/electrical-panels  PASS  PASS  =
  quote-extraction/painting-es        PASS  PASS  =
  quote-extraction/roof-no-price      PASS  FAIL  regressed
  quote-extraction/cleaning-discount  FAIL  PASS  fixed

  Pass rate    85.7% → 85.7%  (±0.0 pp)
  Cost         $0.00599 → $0.00028  (-$0.00571)
  Latency p50  420 ms → 222 ms  (-198 ms)
  Changes      1 fixed · 1 regressed · 5 unchanged
```

## CLI

```text
llm-evals run <suites...> --provider <name[:model]> [options]
llm-evals compare <report-a.json> <report-b.json> [--fail-on-regression]
llm-evals compare <suites...> --a <name[:model]> --b <name[:model]> [options]
```

| Option                   | Default          | Description                                                                   |
| ------------------------ | ---------------- | ----------------------------------------------------------------------------- |
| `-p, --provider`         | (required)       | `anthropic`, `openai` or `mock`, optionally with a model: `openai:gpt-4.1`    |
| `-m, --model`            | provider default | Model id. Anthropic defaults to `claude-sonnet-5-5`, OpenAI to `gpt-4o-mini`. |
| `--mock <file>`          |                  | Response fixture for the mock provider.                                       |
| `--judge <spec>`         |                  | Provider for `judge` assertions, e.g. `anthropic:claude-haiku-5-5`.           |
| `--concurrency <n>`      | `4`              | Cases in flight.                                                              |
| `--retries <n>`          | `2`              | Retries per call, with exponential backoff.                                   |
| `--timeout <ms>`         | `60000`          | Timeout per attempt.                                                          |
| `--tag <tag>`            |                  | Only run cases with this tag. Repeatable.                                     |
| `--price <in,out>`       | built-in table   | USD per 1M input/output tokens, for models not in the table.                  |
| `--min-pass-rate <0..1>` | `1`              | Exit with code 1 below this pass rate.                                        |
| `-o, --out <file>`       |                  | Write the JSON report (or the comparison, for `compare`).                     |
| `--fail-on-regression`   |                  | `compare`: exit with code 1 if any case passed in A but not in B.             |
| `--no-color`             |                  | Disable colors. `NO_COLOR` and `FORCE_COLOR` are honored.                     |

Exit codes: `0` success, `1` quality gate failed, `2` usage, configuration or runtime error. Quote globs (`"evals/*.json"`) so they expand the same way on every shell.

### In CI

```yaml
- run: npx llm-evals run "evals/*.eval.*" --provider anthropic --min-pass-rate 0.9 --out reports/evals.json
  env:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: eval-report
    path: reports/evals.json
```

This repository's own [CI](.github/workflows/ci.yml) runs the example against the mock provider, so it needs no secrets.

## Programmatic API

```ts
import {
  createAnthropicProvider,
  loadSuites,
  runEvals,
  formatRunReport,
  createStyle,
} from "llm-evals-lite";

const suites = await loadSuites(["evals/*.eval.*"]);
const report = await runEvals(suites, {
  provider: createAnthropicProvider({ model: "claude-sonnet-5-5" }),
  judge: createAnthropicProvider({ model: "claude-haiku-5-5" }),
  concurrency: 8,
  retries: 3,
  timeoutMs: 30_000,
  onCaseComplete: (result, { done, total }) => console.log(`${done}/${total} ${result.id}`),
});

console.log(formatRunReport(report, createStyle(true)));
if (report.summary.passRate < 0.9) process.exitCode = 1;
```

### Bring your own provider

```ts
import type { Provider } from "llm-evals-lite";

const local: Provider = {
  name: "local",
  model: "my-finetune-v3",
  async complete({ system, prompt, maxTokens, signal }) {
    const res = await fetch("http://localhost:8080/generate", {
      method: "POST",
      body: JSON.stringify({ system, prompt, maxTokens }),
      signal, // lets the runner's timeout cancel the request
    });
    const data = (await res.json()) as { text: string; inputTokens: number; outputTokens: number };
    return {
      text: data.text,
      model: "my-finetune-v3",
      usage: { inputTokens: data.inputTokens, outputTokens: data.outputTokens },
    };
  },
};
```

Throw a `ProviderError` with `retryable: true` (rate limits, 5xx, network) to have the runner retry the call; any other error fails the case immediately.

### Mock provider

`MockProvider` answers from an ordered list of rules: the first rule whose `caseId`, `purpose` (`generate` or `judge`) and `match` regex fit the request wins. Rules can simulate latency, token usage and transient failures (`failTimes`), which makes it easy to test retries and timeouts. Fixtures are plain JSON; see [`examples/quote-extraction/mock`](examples/quote-extraction/mock).

## Design notes

- **One owner for retries.** SDK retries are disabled (`maxRetries: 0`), so backoff, `retry-after` and timeouts behave the same for every provider and every attempt is counted in the report.
- **Failures are data.** A provider error after the last retry becomes an `error` case in the report instead of crashing the run, and `withRetry` returns a result object instead of throwing.
- **No silent passes.** Unknown template variables, globs that match nothing and missing judge providers are errors or visible skips, never an empty prompt or a green run.
- **What you pay is what you measured.** Cost uses the model you requested, and the report also stores the model the API says it served. Refusals and truncation are kept as `stopReason` rather than retried or hidden.
- **Optional SDKs.** Provider SDKs are optional peer dependencies loaded with dynamic `import()`, so you only install what you use, and the public types never depend on them.

## Development

```bash
npm install
npm run typecheck      # tsc, strict + exactOptionalPropertyTypes + noUncheckedIndexedAccess
npm run lint           # typescript-eslint, strict type-checked rules
npm test               # Vitest; providers are tested with mocked SDKs, no network
npm run build          # emits ESM + .d.ts to dist/
npm run example        # runs the example with the mock provider
```

## Roadmap

Honest status: this is a small, well-tested core, not a platform. Things I would add next, roughly in order:

- [ ] Publish to npm with provenance.
- [ ] Repeated runs per case (`--repeat n`) with variance, since a single sample of a non-deterministic model is noisy.
- [ ] Multi-turn cases and tool-use assertions.
- [ ] Response caching keyed by prompt and model, to iterate on assertions without paying again.
- [ ] Streaming support and time-to-first-token in the latency stats.
- [ ] An HTML report and a JSON Schema for suite files (editor autocompletion).
- [ ] More adapters (Gemini, Bedrock, local models via OpenAI-compatible servers are already covered by `baseURL`).

Known limitations: prices in the built-in table are a snapshot (override them with `--price` or `RunOptions.price`), and the judge is only as reliable as the model and rubric you give it, so keep deterministic assertions as the backbone.

## En español

`llm-evals-lite` es un runner de evaluaciones para tareas con LLM, chico y agnóstico del proveedor. Los casos se escriben en JSON o TypeScript, cada uno con su input, sus expectativas y sus tags. Las aserciones cubren texto (`contains`, `notContains`, `regex`), JSON validado con un schema de zod, números con tolerancia (por ejemplo, el total de un presupuesto extraído) y, de forma opcional, un LLM como juez con rúbrica.

Trae adapters para Anthropic y OpenAI y un `MockProvider` determinista para tests. El runner limita la concurrencia, reintenta con backoff, aplica timeout y registra costo y latencia por caso. La CLI muestra una tabla, guarda un reporte JSON, sale con código distinto de cero si el pass rate cae por debajo del mínimo y compara dos modelos o dos reportes caso por caso.

Para probarlo sin API key: `npm install` y después `npm run example:compare`.

## License

[MIT](LICENSE) © Tomás Riat
