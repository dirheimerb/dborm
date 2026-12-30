import type { Binding, ColumnMode } from "./types.ts";

/** Convert an application value to its SQLite storage form. NULL is always SQL NULL. */
export function encode(mode: ColumnMode | undefined, value: unknown, label = "value"): Binding {
  const invalid = (expected: string): never => { throw new Error("Expected " + expected + " for " + label); };
  if (value === null) return null;
  switch (mode) {
    case "boolean": return typeof value === "boolean" ? Number(value) : invalid("a boolean");
    case "bigint": return typeof value === "bigint" ? value : invalid("a bigint");
    case "timestamp": return value instanceof Date && !Number.isNaN(value.getTime()) ? value.getTime() : invalid("a valid Date");
    case "json": return JSON.stringify(value) ?? invalid("a JSON value");
  }
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite SQL value for " + label);
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value instanceof Uint8Array) return value;
  throw new Error("Unsupported SQL binding for " + label);
}

function decode(mode: ColumnMode | undefined, value: unknown, label: string): unknown {
  if (value === null || (mode === "bigint" && typeof value === "bigint")) return value;
  if (mode === "json") return JSON.parse(String(value));
  let plain = value;
  if (typeof value === "bigint") {
    plain = Number(value);
    if (!Number.isSafeInteger(plain)) throw new RangeError("Integer in " + label + " exceeds the safe number range; use column.bigint()");
  }
  if (mode === "boolean") return plain !== 0;
  if (mode === "timestamp") return new Date(plain as number);
  return plain;
}

type Fields = Readonly<Record<string, { readonly mode?: ColumnMode }>>;
export const needsBigInts = (fields: Fields): boolean => Object.values(fields).some(f => f.mode === "bigint");

/** Decodes freshly read rows in place. */
export function decodeRows(rows: Record<string, unknown>[], fields: Fields): Record<string, unknown>[] {
  if (!Object.values(fields).some(f => f.mode)) return rows;
  for (const row of rows) for (const key of Object.keys(row))
    row[key] = decode(Object.hasOwn(fields, key) ? fields[key]!.mode : undefined, row[key], key);
  return rows;
}
