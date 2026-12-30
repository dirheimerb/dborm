import type { Binding, ColumnDefinition, TableDefinition } from "./types.ts";
import { identifier } from "./sql.ts";
import { expression, type Expression } from "./expressions.ts";

export type Columns = Readonly<Record<string, ColumnDefinition>>;
type StorageValue<C extends ColumnDefinition> =
  C["type"] extends "TEXT" ? string :
  C["type"] extends "INTEGER" | "REAL" ? number :
  C["type"] extends "BLOB" ? Uint8Array : Exclude<Binding,null>;
export type ColumnValue<C extends ColumnDefinition> =
  C extends { nullable: false } | { primaryKey: true } ? StorageValue<C> : StorageValue<C> | null;
type GeneratedKeys<C extends Columns> = { [K in keyof C]: C[K] extends { generated: object } ? K : never }[keyof C];
type OptionalKeys<C extends Columns> = { [K in keyof C]: C[K] extends { default: unknown } | { autoIncrement: true }
  ? K : C[K] extends {nullable:false}|{primaryKey:true} ? never : K }[keyof C];
type WritableKeys<C extends Columns> = Exclude<keyof C, GeneratedKeys<C>>;
export type SelectRow<C extends Columns> = { -readonly [K in keyof C]: ColumnValue<C[K]> };
export type InsertRow<C extends Columns> =
  { -readonly [K in Exclude<WritableKeys<C>,OptionalKeys<C>>]: ColumnValue<C[K]> } &
  { -readonly [K in Extract<WritableKeys<C>,OptionalKeys<C>>]?: ColumnValue<C[K]> };
export type UpdateRow<C extends Columns> = { -readonly [K in WritableKeys<C>]?: ColumnValue<C[K]> };
export interface ColumnRef<T extends Binding = Binding> extends Expression<T> { readonly table: string; readonly name: string; }
export interface TableModel<C extends Columns = Columns> extends TableDefinition {
  readonly columns: C;
  readonly fields: { readonly [K in keyof C]: ColumnRef<ColumnValue<C[K]>> };
}
/** Logical schema and SQL expression references in a single typed model. */
export function defineTable<const C extends Columns>(
  name: string, columns: C, options: Omit<TableDefinition,"name"|"columns"> = {}
): TableModel<C> {
  const safeColumns = Object.freeze(Object.fromEntries(Object.entries(columns).map(([key,value])=>[key,Object.freeze({...value})]))) as C;
  const fields = Object.fromEntries(Object.keys(safeColumns).map(key=>[key,Object.freeze({
    ...expression(identifier(name)+"."+identifier(key)), table:name, name:key
  })])) as TableModel<C>["fields"];
  return Object.freeze({...options,name,columns:safeColumns,fields:Object.freeze(fields)});
}
export type InferSelect<T extends TableModel> = SelectRow<T["columns"]>;
export type InferInsert<T extends TableModel> = InsertRow<T["columns"]>;
export type InferUpdate<T extends TableModel> = UpdateRow<T["columns"]>;

/** Helpers preserve literal flags for inferred insert and select types. */
export const column = {
  text: <const O extends Omit<ColumnDefinition,"type"> = {}>(opts?: O): {type:"TEXT"} & O => ({...opts,type:"TEXT"}) as {type:"TEXT"} & O,
  integer: <const O extends Omit<ColumnDefinition,"type"> = {}>(opts?: O): {type:"INTEGER"} & O => ({...opts,type:"INTEGER"}) as {type:"INTEGER"} & O,
  real: <const O extends Omit<ColumnDefinition,"type"> = {}>(opts?: O): {type:"REAL"} & O => ({...opts,type:"REAL"}) as {type:"REAL"} & O,
  blob: <const O extends Omit<ColumnDefinition,"type"> = {}>(opts?: O): {type:"BLOB"} & O => ({...opts,type:"BLOB"}) as {type:"BLOB"} & O,
  numeric: <const O extends Omit<ColumnDefinition,"type"> = {}>(opts?: O): {type:"NUMERIC"} & O => ({...opts,type:"NUMERIC"}) as {type:"NUMERIC"} & O
};
