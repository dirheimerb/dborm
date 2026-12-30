import type { SqlExpression } from "./types.ts";
export function identifier(value: string): string {
  if (!value.trim() || value.includes("\0")) throw new Error("Invalid SQL identifier");
  return '"' + value.replaceAll('"', '""') + '"';
}
/** Only for developer-authored SQL. Never wrap untrusted user input. */
export function trustedSql(sql: string): SqlExpression {
  if (!sql.trim() || sql.includes("\0")) throw new Error("Invalid SQL expression");
  return Object.freeze({ sql });
}
export function literal(value: string | number | bigint | boolean | null): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite default");
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error("NUL in SQL literal");
    return "'" + value.replaceAll("'", "''") + "'";
  }
  return String(value);
}
export function oneOf<T extends string>(value: T, choices: readonly T[]): T {
  if (!choices.includes(value)) throw new Error("Unsupported SQL token: " + value);
  return value;
}
export function identifiers(values: readonly string[]): string {
  if (!values.length || new Set(values.map(v => v.toLowerCase())).size !== values.length)
    throw new Error("Expected non-empty, distinct columns");
  return values.map(identifier).join(", ");
}
