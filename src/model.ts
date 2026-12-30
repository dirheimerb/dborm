import type { Binding, ColumnDefinition, TableDefinition } from "./types.ts";
import { identifier } from "./sql.ts";
import { expression, type Expression } from "./expressions.ts";

export type Columns = Readonly<Record<string, ColumnDefinition>>;
type StorageValue<C extends ColumnDefinition> =
  C extends { mode: "boolean" } ? boolean :
  C extends { mode: "bigint" } ? bigint :
  C extends { mode: "timestamp" } ? Date :
  C extends { mode: "json"; jsonType?: infer J } ? J :
  C["type"] extends "TEXT" ? string :
  C["type"] extends "INTEGER" | "REAL" ? number :
  C["type"] extends "BLOB" ? Uint8Array : Exclude<Binding,null>;
export type ColumnValue<C extends ColumnDefinition> =
  C extends { nullable: false } | { primaryKey: true } ? StorageValue<C> : StorageValue<C> | null;
type GeneratedKeys<C extends Columns> = { [K in keyof C]: C[K] extends { generated: object } ? K : never }[keyof C];
type OptionalKeys<C extends Columns> = { [K in keyof C]: C[K] extends { default: unknown } | { autoIncrement: true } | { type: "INTEGER"; primaryKey: true }
  ? K : C[K] extends {nullable:false}|{primaryKey:true} ? never : K }[keyof C];
type WritableKeys<C extends Columns> = Exclude<keyof C, GeneratedKeys<C>>;
export type SelectRow<C extends Columns> = { -readonly [K in keyof C]: ColumnValue<C[K]> };
export type InsertRow<C extends Columns> =
  { -readonly [K in Exclude<WritableKeys<C>,OptionalKeys<C>>]: ColumnValue<C[K]> } &
  { -readonly [K in Extract<WritableKeys<C>,OptionalKeys<C>>]?: ColumnValue<C[K]> };
export type UpdateRow<C extends Columns> = { -readonly [K in WritableKeys<C>]?: ColumnValue<C[K]> };
export interface ColumnRef<T = unknown, N extends string = string> extends Expression<T> { readonly table: N; readonly name: string; }
/** Anything a query can read from: a table model or an alias of one. */
export interface TableSource<C extends Columns = Columns, N extends string = string> {
  readonly name: N;
  readonly columns: C;
  readonly fields: { readonly [K in keyof C]: ColumnRef<ColumnValue<C[K]>, N> };
  /** Underlying table name, when this is an alias. */
  readonly source?: string;
}
export interface TableModel<C extends Columns = Columns, N extends string = string> extends TableDefinition, TableSource<C, N> {
  readonly name: N;
  readonly columns: C;
  readonly source?: never;
}
function fieldRefs<C extends Columns, N extends string>(table: N, columns: C): TableSource<C, N>["fields"] {
  return Object.freeze(Object.fromEntries(Object.entries(columns).map(([name,c])=>[name,Object.freeze({
    ...expression(identifier(table)+"."+identifier(name),[],c.mode), table, name
  })]))) as TableSource<C, N>["fields"];
}
/** Read the same table more than once in a query, e.g. for self-joins. */
export function alias<C extends Columns, const N extends string>(table: TableModel<C>, name: N): TableSource<C, N> & { readonly source: string } {
  return Object.freeze({name,columns:table.columns,fields:fieldRefs(name,table.columns),source:table.name});
}
/** Logical schema and SQL expression references in a single typed model. */
export function defineTable<const C extends Columns, const N extends string>(
  name: N, columns: C, options: Omit<TableDefinition,"name"|"columns"> = {}
): TableModel<C, N> {
  const safeColumns = Object.freeze(Object.fromEntries(Object.entries(columns).map(([key,value])=>[key,Object.freeze({...value})]))) as C;
  return Object.freeze({...options,name,columns:safeColumns,fields:fieldRefs(name,safeColumns)});
}
export type InferSelect<T extends TableModel> = SelectRow<T["columns"]>;
export type InferInsert<T extends TableModel> = InsertRow<T["columns"]>;
export type InferUpdate<T extends TableModel> = UpdateRow<T["columns"]>;

type Options = Omit<ColumnDefinition,"type"|"mode"|"jsonType">;
/** Helpers preserve literal flags for inferred insert and select types. */
export const column = {
  text: <const O extends Options = {}>(opts?: O): {type:"TEXT"} & O => ({...opts,type:"TEXT"}) as {type:"TEXT"} & O,
  integer: <const O extends Options = {}>(opts?: O): {type:"INTEGER"} & O => ({...opts,type:"INTEGER"}) as {type:"INTEGER"} & O,
  real: <const O extends Options = {}>(opts?: O): {type:"REAL"} & O => ({...opts,type:"REAL"}) as {type:"REAL"} & O,
  blob: <const O extends Options = {}>(opts?: O): {type:"BLOB"} & O => ({...opts,type:"BLOB"}) as {type:"BLOB"} & O,
  numeric: <const O extends Options = {}>(opts?: O): {type:"NUMERIC"} & O => ({...opts,type:"NUMERIC"}) as {type:"NUMERIC"} & O,
  any: <const O extends Options = {}>(opts?: O): {type:"ANY"} & O => ({...opts,type:"ANY"}) as {type:"ANY"} & O,
  /** Stored as INTEGER 0 or 1. */
  boolean: <const O extends Options = {}>(opts?: O): {type:"INTEGER";mode:"boolean"} & O => ({...opts,type:"INTEGER",mode:"boolean"}) as {type:"INTEGER";mode:"boolean"} & O,
  /** Full 64-bit INTEGER, always read as a bigint. */
  bigint: <const O extends Options = {}>(opts?: O): {type:"INTEGER";mode:"bigint"} & O => ({...opts,type:"INTEGER",mode:"bigint"}) as {type:"INTEGER";mode:"bigint"} & O,
  /** A Date stored as INTEGER Unix milliseconds. */
  timestamp: <const O extends Options = {}>(opts?: O): {type:"INTEGER";mode:"timestamp"} & O => ({...opts,type:"INTEGER",mode:"timestamp"}) as {type:"INTEGER";mode:"timestamp"} & O,
  /** Stored as JSON text. Curried so T can be given while options are inferred: column.json<string[]>()({nullable:false}). */
  json: <T>() => <const O extends Options = {}>(opts?: O): {type:"TEXT";mode:"json";jsonType?:T} & O => ({...opts,type:"TEXT",mode:"json"}) as {type:"TEXT";mode:"json";jsonType?:T} & O
};
