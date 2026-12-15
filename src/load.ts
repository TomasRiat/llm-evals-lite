import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { glob, isDynamicPattern } from "tinyglobby";
import { ConfigError, errorMessage } from "./errors.js";
import { parseSuite, type Suite } from "./suite.js";

const MODULE_EXTENSIONS = new Set([".js", ".mjs", ".ts", ".mts"]);

/**
 * Expands file paths and glob patterns (quoted globs work the same on every shell).
 * Fails when a pattern matches nothing, so a typo never turns into an empty, green run.
 */
export async function resolveSuitePaths(patterns: readonly string[], cwd = process.cwd()) {
  const files = new Set<string>();
  for (const pattern of patterns) {
    const normalized = pattern.replaceAll("\\", "/");
    const matches = isDynamicPattern(normalized)
      ? await glob(normalized, { cwd, absolute: true })
      : [path.resolve(cwd, pattern)];
    if (matches.length === 0) throw new ConfigError(`No suite files match "${pattern}"`);
    for (const match of matches) files.add(path.normalize(match));
  }
  return [...files].sort();
}

/**
 * Loads a suite from `.json`, or from a JS/TS module whose default export is the suite.
 * TS files rely on Node's built-in type stripping (Node >= 22.18).
 */
export async function loadSuite(file: string): Promise<Suite> {
  const extension = path.extname(file).toLowerCase();
  let data: unknown;

  if (extension === ".json") {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      throw new ConfigError(`Cannot read ${file}: ${errorMessage(error)}`);
    }
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new ConfigError(`${file} is not valid JSON: ${errorMessage(error)}`);
    }
  } else if (MODULE_EXTENSIONS.has(extension)) {
    const mod = (await import(pathToFileURL(path.resolve(file)).href)) as { default?: unknown };
    if (mod.default === undefined) {
      throw new ConfigError(`${file} must have a default export (use defineSuite)`);
    }
    data = mod.default;
  } else {
    throw new ConfigError(`Unsupported suite file type "${extension}" (${file})`);
  }

  return parseSuite(data, file);
}

export async function loadSuites(patterns: readonly string[], cwd?: string): Promise<Suite[]> {
  const files = await resolveSuitePaths(patterns, cwd);
  const suites = await Promise.all(files.map(loadSuite));
  const names = new Set<string>();
  for (const suite of suites) {
    if (names.has(suite.name)) throw new ConfigError(`Two suites are named "${suite.name}"`);
    names.add(suite.name);
  }
  return suites;
}
