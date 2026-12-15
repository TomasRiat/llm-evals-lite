import { describe, expect, it } from "vitest";
import { getPath, parseJsonOutput } from "../src/json-output.js";

describe("parseJsonOutput", () => {
  it("parses plain JSON", () => {
    expect(parseJsonOutput('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
  });

  it("parses JSON inside a markdown fence", () => {
    const text = 'Here you go:\n```json\n{"total": 42}\n```\nAnything else?';
    expect(parseJsonOutput(text)).toEqual({ ok: true, value: { total: 42 } });
  });

  it("parses the outermost object when surrounded by prose", () => {
    expect(parseJsonOutput('Sure! {"items": [1, 2]} Hope it helps.')).toEqual({
      ok: true,
      value: { items: [1, 2] },
    });
  });

  it("parses top-level arrays", () => {
    expect(parseJsonOutput("Result: [1, 2, 3]")).toEqual({ ok: true, value: [1, 2, 3] });
  });

  it("reports invalid JSON", () => {
    expect(parseJsonOutput("not json at all").ok).toBe(false);
  });
});

describe("getPath", () => {
  const value = { items: [{ unitPrice: 85 }, { unitPrice: null }], total: 165 };

  it("reads nested object and array paths", () => {
    expect(getPath(value, "total")).toBe(165);
    expect(getPath(value, "items.0.unitPrice")).toBe(85);
    expect(getPath(value, "items.1.unitPrice")).toBeNull();
  });

  it("supports array length", () => {
    expect(getPath(value, "items.length")).toBe(2);
  });

  it("returns undefined for missing segments and inherited properties", () => {
    expect(getPath(value, "items.5.unitPrice")).toBeUndefined();
    expect(getPath(value, "customer.name")).toBeUndefined();
    expect(getPath(value, "toString")).toBeUndefined();
    expect(getPath(value, "items.first")).toBeUndefined();
  });
});
