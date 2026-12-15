export type JsonParseResult = { ok: true; value: unknown } | { ok: false; error: string };

const FENCED = /```(?:json)?\s*\n([\s\S]*?)\n?```/i;

/**
 * Parses JSON from model output. Models often wrap JSON in a Markdown fence or add a
 * sentence around it, so this tries, in order: the whole text, a fenced block, and the
 * outermost `{...}` / `[...]` span.
 */
export function parseJsonOutput(text: string): JsonParseResult {
  const candidates = [text.trim()];
  const fenced = FENCED.exec(text)?.[1];
  if (fenced) candidates.push(fenced.trim());
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ] as const) {
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));
  }

  for (const candidate of candidates) {
    try {
      return { ok: true, value: JSON.parse(candidate) as unknown };
    } catch {
      // try the next candidate
    }
  }
  return { ok: false, error: "Output is not valid JSON" };
}

/**
 * Reads a dot path such as `items.0.unitPrice` or `items.length`.
 * Returns `undefined` when any segment is missing.
 */
export function getPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      if (segment === "length") {
        current = current.length;
        continue;
      }
      if (!/^\d+$/.test(segment)) return undefined;
      current = current[Number(segment)];
    } else if (typeof current === "object" && current !== null && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}
