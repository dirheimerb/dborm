interface Token { readonly text: string; readonly word: string | null }

/** Identifiers normalize to lower-case quoted form, so users, "Users" and [users] compare equal. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\s+|('(?:[^']|'')*')|"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\]|([\p{L}\p{N}_$]+)|([\s\S])/gu;
  for (const [, text, double, backtick, bracket, word, symbol] of sql.matchAll(pattern)) {
    const quoted = double?.replaceAll('""', '"') ?? backtick?.replaceAll("``", "`") ?? bracket;
    if (text !== undefined) tokens.push({ text, word: null });
    else if (quoted !== undefined) tokens.push({ text: JSON.stringify(quoted.toLowerCase()), word: null });
    else if (word !== undefined) tokens.push({ text: JSON.stringify(word.toLowerCase()), word: word.toUpperCase() });
    else if (symbol !== undefined) tokens.push({ text: symbol, word: null });
  }
  return tokens;
}

const clauseStarts = new Set(["CONSTRAINT", "PRIMARY", "NOT", "UNIQUE", "CHECK", "DEFAULT", "COLLATE", "REFERENCES", "GENERATED"]);

interface Part { readonly text: string; /** First token: the name, for a column. */ readonly head: string; readonly column: boolean }

/** Normalized columns, table constraints and table options of a CREATE TABLE statement. */
function tableParts(sql: string): Part[] {
  const tokens = tokenize(sql);
  const parts: Part[] = [];
  let clauses: string[][] = [[]];
  let depth = 0;
  const flush = (prefix = ""): void => {
    const [definition = [], ...others] = clauses;
    const head = definition.join(" ");
    // INTEGER PRIMARY KEY is a rowid alias and never null, so NOT NULL is redundant.
    const rowid = definition[1] === '"integer"' && others.some(c => c[0] === '"primary"');
    const rest = others.map(c => c.join(" ")).filter(c => !(rowid && c === '"not" "null"'));
    // Column clause order has no meaning: NOT NULL UNIQUE is UNIQUE NOT NULL.
    const text = [head, ...rest.sort()].filter(Boolean).join(" ");
    if (text) parts.push({ text: prefix + text, head: definition[0] ?? "", column: prefix === "" && definition.length > 0 });
    clauses = [[]];
  };
  for (const token of tokens.slice(tokens.findIndex(t => t.text === "("))) {
    if (token.text === "(" && depth++ === 0) continue;
    if (token.text === ")" && --depth === 0) { flush(); continue; }
    if (token.text === "," && depth <= 1) { flush(depth === 0 ? "option " : ""); continue; }
    if (token.text === ";" && depth === 0) continue;
    if (depth === 1 && token.word !== null && clauseStarts.has(token.word)) clauses.push([]);
    clauses.at(-1)!.push(token.text);
  }
  flush("option ");
  return parts;
}

/**
 * Differences between a live CREATE TABLE statement and the one a definition compiles to.
 * Pass columns to ignore differences in any other column.
 */
export function schemaDrift(live: string, expected: string, columns?: readonly string[]): string[] {
  const names = columns && new Set(columns.map(c => JSON.stringify(c.toLowerCase())));
  const parts = (sql: string): string[] => tableParts(sql).filter(p => !names || !p.column || names.has(p.head)).map(p => p.text);
  const actual = parts(live), wanted = parts(expected);
  return [
    ...actual.filter(p => !wanted.includes(p)).map(p => "only in database: " + p),
    ...wanted.filter(p => !actual.includes(p)).map(p => "only in definition: " + p)
  ];
}
