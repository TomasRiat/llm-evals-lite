import { ConfigError } from "./errors.js";

const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/**
 * Replaces `{{name}}` placeholders. Unknown names throw instead of rendering an empty
 * string, because a silently broken prompt produces misleading eval results.
 */
export function renderTemplate(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    const value = vars[name];
    if (value === undefined) {
      throw new ConfigError(`Unknown template variable "{{${name}}}"`);
    }
    return value;
  });
}
