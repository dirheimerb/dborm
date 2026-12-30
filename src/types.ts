export type SqlType = "TEXT" | "INTEGER" | "REAL" | "BLOB" | "NUMERIC" | "ANY";
export type Binding = string | number | bigint | Uint8Array | null;
/** How a column is represented in application code; does not affect the SQL schema. */
export type ColumnMode = "boolean" | "bigint" | "timestamp" | "json";
export type Action = "NO ACTION" | "RESTRICT" | "CASCADE" | "SET NULL" | "SET DEFAULT";
export interface SqlExpression { readonly sql: string }
export interface ForeignReference {
  table: string;
  column: string;
  onDelete?: Action;
  onUpdate?: Action;
}
export interface ColumnDefinition {
  type: SqlType;
  mode?: ColumnMode;
  /** Type-level only: the value type of a json column. */
  jsonType?: unknown;
  nullable?: boolean;
  primaryKey?: boolean;
  autoIncrement?: boolean;
  unique?: boolean;
  default?: string | number | bigint | boolean | null | SqlExpression;
  references?: ForeignReference;
  check?: SqlExpression;
  generated?: { expression: SqlExpression; storage?: "VIRTUAL" | "STORED" };
  collate?: "BINARY" | "NOCASE" | "RTRIM";
}
export type Constraint =
  | { kind: "primaryKey" | "unique"; name?: string; columns: readonly string[] }
  | { kind: "check"; name?: string; expression: SqlExpression }
  | { kind: "foreignKey"; name?: string; columns: readonly string[];
      references: { table: string; columns: readonly string[] };
      onDelete?: Action; onUpdate?: Action };
export interface TableDefinition {
  name: string;
  columns: Readonly<Record<string, ColumnDefinition>>;
  constraints?: readonly Constraint[];
  strict?: boolean;
  withoutRowid?: boolean;
}
export interface IndexDefinition {
  name: string;
  table: string;
  columns: readonly (string | { column: string; direction?: "ASC" | "DESC" })[];
  unique?: boolean;
  where?: SqlExpression;
}
export interface ViewDefinition { name: string; query: SqlExpression }
export interface TriggerDefinition {
  name: string;
  table: string;
  timing: "BEFORE" | "AFTER" | "INSTEAD OF";
  event: "INSERT" | "UPDATE" | "DELETE";
  when?: SqlExpression;
  statements: readonly SqlExpression[];
}
export interface SchemaDialect {
  createTable(table: TableDefinition, ifNotExists?: boolean): string;
  dropTable(table: string): string;
  renameTable(table: string, name: string): string;
  addColumn(table: string, column: string, definition: ColumnDefinition): string;
  removeColumn(table: string, column: string): string;
  renameColumn(table: string, column: string, name: string): string;
  createIndex(index: IndexDefinition): string;
  dropIndex(name: string): string;
  createView(view: ViewDefinition): string;
  dropView(name: string): string;
  createTrigger(trigger: TriggerDefinition): string;
  dropTrigger(name: string): string;
}
export interface RebuildOptions {
  /** Map target column to old column or explicit trusted SQL expression. */
  copy?: Readonly<Record<string, string | SqlExpression>>;
  /** Required when intentionally dropping existing columns. */
  allowDataLoss?: boolean;
  /**
   * Let alterColumn/addConstraint/removeConstraint proceed when the supplied definition differs
   * from the live table. Anything missing from the definition is dropped.
   */
  allowSchemaDrift?: boolean;
  /** Explicitly replace all SQL-defined indexes/triggers owned by the table. */
  recreate?: readonly SqlExpression[];
}
