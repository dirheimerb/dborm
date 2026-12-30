import type { Binding } from "./types.ts";
import type { DatabaseAdapter } from "./database.ts";
import type { ColumnRef, Columns, InsertRow, SelectRow, TableModel, TableSource, UpdateRow } from "./model.ts";
import { and, isExpression, type Expression, type Predicate, type Sort } from "./expressions.ts";
import { decodeRows, encode, needsBigInts } from "./codec.ts";
import { identifier as id, identifiers } from "./sql.ts";

export interface CompiledQuery { readonly sql: string; readonly parameters: readonly Binding[] }
export type Projection = Readonly<Record<string, Expression>>;
/** Columns of a left-joined table (J) can be null; other expressions keep their declared type. */
type Joined<T, N extends string, J extends string> = [J] extends [never] ? T : string extends N ? T | null : N extends J ? T | null : T;
export type ProjectedRow<P extends Projection, J extends string = never> = {
  -readonly [K in keyof P]: P[K] extends ColumnRef<infer T, infer N> ? Joined<T, N, J> : P[K] extends Expression<infer T> ? T : never
};

interface Source { readonly name: string; readonly source?: string }
interface Join extends Source { readonly type: "INNER" | "LEFT"; readonly on: Predicate }
interface SelectState {
  from: Source; fields: Projection; projected: boolean; joins: readonly Join[]; where?: Predicate;
  groups: readonly Expression[]; having?: Predicate; orders: readonly Sort[]; limit?: number; offset?: number; distinct: boolean;
}
const sourceSQL = (s: Source): string => s.source === undefined ? id(s.name) : id(s.source) + " AS " + id(s.name);
const projectionSQL = (fields: Projection, use: (e: Expression) => string): string =>
  Object.entries(fields).map(([alias, e]) => use(e) + " AS " + id(alias)).join(", ");

function page(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid pagination");
  return n;
}
function checkProjection(fields: Projection): void {
  if (!Object.keys(fields).length) throw new Error("Projection must not be empty");
}
function read(adapter: DatabaseAdapter, query: CompiledQuery, fields: Projection): Record<string, unknown>[] {
  return decodeRows(adapter.query(query.sql, query.parameters, { bigints: needsBigInts(fields) }), fields);
}

/** P is the selected projection; J names the left-joined tables, whose columns may be null. */
export class SelectBuilder<P extends Projection, J extends string = never> {
  private readonly adapter: DatabaseAdapter;
  private readonly state: SelectState;
  constructor(adapter: DatabaseAdapter, state: SelectState) { this.adapter = adapter; this.state = state; }
  private next(patch: Partial<SelectState>): SelectBuilder<P, J> { return new SelectBuilder(this.adapter, { ...this.state, ...patch }); }
  private join(type: Join["type"], table: Source, on: Predicate): SelectState {
    const { name, source } = table;
    if ([this.state.from, ...this.state.joins].some(t => t.name.toLowerCase() === name.toLowerCase()))
      throw new Error("Table " + name + " is already in this query; use alias()");
    return { ...this.state, joins: [...this.state.joins, { type, name, on, ...(source === undefined ? {} : { source }) }] };
  }
  /** Without fields(), only the base table's columns are returned, even after a join. */
  fields<const Q extends Projection>(projection: Q): SelectBuilder<Q, J> {
    checkProjection(projection);
    return new SelectBuilder(this.adapter, { ...this.state, fields: projection, projected: true });
  }
  where(predicate: Predicate): SelectBuilder<P, J> { return this.next({ where: this.state.where ? and(this.state.where, predicate) : predicate }); }
  innerJoin<C extends Columns, N extends string>(table: TableSource<C, N>, on: Predicate): SelectBuilder<P, J> {
    return new SelectBuilder(this.adapter, this.join("INNER", table, on));
  }
  leftJoin<C extends Columns, N extends string>(table: TableSource<C, N>, on: Predicate): SelectBuilder<P, J | N> {
    return new SelectBuilder(this.adapter, this.join("LEFT", table, on));
  }
  groupBy(...groups: readonly Expression[]): SelectBuilder<P, J> { return this.next({ groups }); }
  having(predicate: Predicate): SelectBuilder<P, J> { return this.next({ having: predicate }); }
  orderBy(...orders: readonly Sort[]): SelectBuilder<P, J> { return this.next({ orders }); }
  limit(n: number): SelectBuilder<P, J> { return this.next({ limit: page(n) }); }
  offset(n: number): SelectBuilder<P, J> { return this.next({ offset: page(n) }); }
  distinct(): SelectBuilder<P, J> { return this.next({ distinct: true }); }
  toSQL(): CompiledQuery {
    const s = this.state, parameters: Binding[] = [];
    const use = (e: Expression): string => { parameters.push(...e.parameters); return e.sql; };
    let sql = "SELECT " + (s.distinct ? "DISTINCT " : "") + (s.projected ? projectionSQL(s.fields, use) : id(s.from.name) + ".*") + " FROM " + sourceSQL(s.from);
    for (const j of s.joins) sql += " " + j.type + " JOIN " + sourceSQL(j) + " ON " + use(j.on);
    if (s.where) sql += " WHERE " + use(s.where);
    if (s.groups.length) sql += " GROUP BY " + s.groups.map(use).join(", ");
    if (s.having) sql += " HAVING " + use(s.having);
    if (s.orders.length) sql += " ORDER BY " + s.orders.map(o => use(o.expression) + (o.direction === "DESC" ? " DESC" : " ASC")).join(", ");
    if (s.limit !== undefined) { sql += " LIMIT ?"; parameters.push(s.limit); }
    else if (s.offset !== undefined) sql += " LIMIT -1";
    if (s.offset !== undefined) { sql += " OFFSET ?"; parameters.push(s.offset); }
    return { sql, parameters };
  }
  all(): ProjectedRow<P, J>[] { return read(this.adapter, this.toSQL(), this.state.fields) as ProjectedRow<P, J>[]; }
  first(): ProjectedRow<P, J> | undefined { return this.limit(Math.min(this.state.limit ?? 1, 1)).all()[0]; }
  execute(): ProjectedRow<P, J>[] { return this.all(); }
}
export function select<C extends Columns, N extends string>(adapter: DatabaseAdapter, table: TableSource<C, N>): SelectBuilder<TableSource<C, N>["fields"]> {
  return new SelectBuilder(adapter, { from: table, fields: table.fields, projected: false, joins: [], groups: [], orders: [], distinct: false });
}

type MutationResult = ReturnType<DatabaseAdapter["execute"]>;
export type SetValues<C extends Columns> = { [K in keyof UpdateRow<C>]?: UpdateRow<C>[K] | Expression<Exclude<UpdateRow<C>[K], undefined>> };
type Entry = [string, Binding | Expression];
function checkedEntries<C extends Columns>(table: TableModel<C>, data: object): Entry[] {
  return Object.entries(data).filter(([, v]) => v !== undefined).map(([key, value]) => {
    if (!Object.hasOwn(table.columns, key) || table.columns[key]?.generated) throw new Error("Unknown or generated column: " + key);
    return [key, isExpression(value) ? value : encode(table.columns[key]?.mode, value, key)];
  });
}
function useValue(value: Binding | Expression, parameters: Binding[]): string {
  if (isExpression(value)) { parameters.push(...value.parameters); return value.sql; }
  parameters.push(value);
  return "?";
}
function assignments<C extends Columns>(table: TableModel<C>, values: object, parameters: Binding[]): string {
  const entries = checkedEntries(table, values);
  if (!entries.length) throw new Error("No values to update");
  return entries.map(([key, value]) => id(key) + " = " + useValue(value, parameters)).join(", ");
}
function returningSQL(fields: Projection | true | undefined, parameters: Binding[]): string {
  if (!fields) return "";
  if (fields === true) return " RETURNING *";
  checkProjection(fields);
  return " RETURNING " + projectionSQL(fields, e => useValue(e, parameters));
}

/** SQLite's default bound-variable limit. */
const MAX_PARAMETERS = 32766;
type Conflict<C extends Columns> = { target: readonly (keyof C & string)[]; update?: SetValues<C> };
export class InsertBuilder<C extends Columns> {
  private readonly adapter: DatabaseAdapter;
  private readonly table: TableModel<C>;
  private readonly rows: readonly InsertRow<C>[];
  private readonly conflict: Conflict<C> | undefined;
  constructor(adapter: DatabaseAdapter, table: TableModel<C>, rows: readonly InsertRow<C>[] = [], conflict?: Conflict<C>) {
    this.adapter = adapter; this.table = table; this.rows = rows; this.conflict = conflict;
  }
  values(row: InsertRow<C> | readonly InsertRow<C>[]): InsertBuilder<C> {
    return new InsertBuilder(this.adapter, this.table, (Array.isArray(row) ? row : [row]) as readonly InsertRow<C>[], this.conflict);
  }
  onConflictDoNothing(...target: readonly (keyof C & string)[]): InsertBuilder<C> { return new InsertBuilder(this.adapter, this.table, this.rows, { target }); }
  onConflictDoUpdate(target: readonly (keyof C & string)[], update: SetValues<C>): InsertBuilder<C> {
    if (!target.length) throw new Error("Conflict target required");
    return new InsertBuilder(this.adapter, this.table, this.rows, { target, update });
  }
  private encoded(): Map<string, Binding | Expression>[] {
    if (!this.rows.length) throw new Error("Insert requires values");
    const data = this.rows.map(r => new Map(checkedEntries(this.table, r))), first = data[0]!;
    if (data.some(r => r.size !== first.size || [...first.keys()].some(k => !r.has(k)))) throw new Error("Bulk insert requires matching columns");
    return data;
  }
  private compile(data: readonly Map<string, Binding | Expression>[], returning?: Projection | true): CompiledQuery {
    const keys = [...data[0]!.keys()], parameters: Binding[] = [];
    let sql = "INSERT INTO " + id(this.table.name);
    if (!keys.length) {
      if (data.length !== 1 || this.conflict) throw new Error("DEFAULT VALUES requires a single row without upsert");
      sql += " DEFAULT VALUES";
    } else sql += " (" + identifiers(keys) + ") VALUES " + data.map(r => "(" + keys.map(k => useValue(r.get(k)!, parameters)).join(", ") + ")").join(", ");
    if (this.conflict) {
      const c = this.conflict;
      if (c.target.some(k => !Object.hasOwn(this.table.columns, k))) throw new Error("Unknown conflict target");
      sql += " ON CONFLICT" + (c.target.length ? " (" + identifiers(c.target) + ")" : "") + (c.update ? " DO UPDATE SET " + assignments(this.table, c.update, parameters) : " DO NOTHING");
    }
    return { sql: sql + returningSQL(returning, parameters), parameters };
  }
  /** Splits rows that would exceed SQLite's variable limit; several batches run in one transaction. */
  private runBatches<T>(returning: Projection | true | undefined, run: (query: CompiledQuery) => T): T[] {
    const data = this.encoded();
    const size = (r: Map<string, Binding | Expression>): number => [...r.values()].reduce<number>((n, v) => n + (isExpression(v) ? v.parameters.length : 1), 0);
    const overhead = this.compile([data[0]!], returning).parameters.length - size(data[0]!);
    const batches: Map<string, Binding | Expression>[][] = [[]];
    let used = overhead;
    for (const row of data) {
      const n = size(row);
      if (used + n > MAX_PARAMETERS && batches.at(-1)!.length) { batches.push([]); used = overhead; }
      batches.at(-1)!.push(row);
      used += n;
    }
    const work = (): T[] => batches.map(b => run(this.compile(b, returning)));
    return batches.length === 1 ? work() : this.adapter.transaction<T[]>(work);
  }
  /** The complete statement. run() and returning() may split large inserts into several. */
  toSQL(returning = false): CompiledQuery { return this.compile(this.encoded(), returning || undefined); }
  run(): MutationResult {
    const results = this.runBatches(undefined, q => this.adapter.execute(q.sql, q.parameters));
    return results.length === 1 ? results[0]! : { changes: results.reduce((n, r) => n + Number(r.changes), 0), lastInsertRowid: results.at(-1)!.lastInsertRowid };
  }
  execute(): MutationResult { return this.run(); }
  returning(): SelectRow<C>[];
  returning<const P extends Projection>(fields: P): ProjectedRow<P>[];
  returning(fields?: Projection): unknown[] {
    return this.runBatches(fields ?? true, q => read(this.adapter, q, fields ?? this.table.fields)).flat();
  }
}

export class MutationBuilder<C extends Columns> {
  private readonly adapter: DatabaseAdapter;
  private readonly table: TableModel<C>;
  private readonly kind: "UPDATE" | "DELETE";
  private readonly data: SetValues<C> | undefined;
  private readonly condition: Predicate | undefined;
  private readonly unrestricted: boolean;
  constructor(adapter: DatabaseAdapter, table: TableModel<C>, kind: "UPDATE" | "DELETE", data?: SetValues<C>, condition?: Predicate, unrestricted = false) {
    this.adapter = adapter; this.table = table; this.kind = kind; this.data = data; this.condition = condition; this.unrestricted = unrestricted;
  }
  set(data: SetValues<C>): MutationBuilder<C> {
    if (this.kind !== "UPDATE") throw new Error("DELETE cannot set values");
    return new MutationBuilder(this.adapter, this.table, this.kind, data, this.condition, this.unrestricted);
  }
  where(condition: Predicate): MutationBuilder<C> {
    return new MutationBuilder(this.adapter, this.table, this.kind, this.data, this.condition ? and(this.condition, condition) : condition, this.unrestricted);
  }
  allowAll(): MutationBuilder<C> { return new MutationBuilder(this.adapter, this.table, this.kind, this.data, this.condition, true); }
  private compile(returning?: Projection | true): CompiledQuery {
    if (!this.condition && !this.unrestricted) throw new Error("Unsafe mutation: add where() or explicitly allowAll()");
    const parameters: Binding[] = [];
    let sql = this.kind === "DELETE" ? "DELETE FROM " + id(this.table.name) : "UPDATE " + id(this.table.name) + " SET " + assignments(this.table, this.data ?? {}, parameters);
    if (this.condition) sql += " WHERE " + useValue(this.condition, parameters);
    return { sql: sql + returningSQL(returning, parameters), parameters };
  }
  toSQL(returning = false): CompiledQuery { return this.compile(returning || undefined); }
  run(): MutationResult { const q = this.toSQL(); return this.adapter.execute(q.sql, q.parameters); }
  execute(): MutationResult { return this.run(); }
  returning(): SelectRow<C>[];
  returning<const P extends Projection>(fields: P): ProjectedRow<P>[];
  returning(fields?: Projection): unknown[] { return read(this.adapter, this.compile(fields ?? true), fields ?? this.table.fields); }
}
