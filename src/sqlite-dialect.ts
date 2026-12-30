import type { Action, ColumnDefinition, Constraint, IndexDefinition, SchemaDialect, TableDefinition, TriggerDefinition, ViewDefinition } from "./types.ts";
import { identifier as id, identifiers, literal, oneOf } from "./sql.ts";
const action = (value: Action): string => oneOf(value, ["NO ACTION","RESTRICT","CASCADE","SET NULL","SET DEFAULT"]);
function actions(v: { onDelete?: Action; onUpdate?: Action }): string {
  return (v.onDelete ? " ON DELETE " + action(v.onDelete) : "") + (v.onUpdate ? " ON UPDATE " + action(v.onUpdate) : "");
}
export function compileColumn(name: string, c: ColumnDefinition): string {
  const parts = [id(name), oneOf(c.type, ["TEXT","INTEGER","REAL","BLOB","NUMERIC","ANY"])];
  if (c.generated && (c.default !== undefined || c.primaryKey || c.autoIncrement))
    throw new Error("Generated column cannot have a default or primary key");
  if (c.autoIncrement && (!c.primaryKey || c.type !== "INTEGER"))
    throw new Error("AUTOINCREMENT requires INTEGER PRIMARY KEY");
  if (c.primaryKey) parts.push("PRIMARY KEY");
  if (c.autoIncrement) parts.push("AUTOINCREMENT");
  if (c.nullable === false || c.primaryKey) parts.push("NOT NULL");
  if (c.unique) parts.push("UNIQUE");
  if (c.collate) parts.push("COLLATE", oneOf(c.collate, ["BINARY","NOCASE","RTRIM"]));
  if (c.default !== undefined) parts.push("DEFAULT", typeof c.default === "object" && c.default !== null ? "(" + c.default.sql + ")" : literal(c.default));
  if (c.check) parts.push("CHECK (" + c.check.sql + ")");
  if (c.references) parts.push("REFERENCES " + id(c.references.table) + " (" + id(c.references.column) + ")" + actions(c.references));
  if (c.generated) parts.push("GENERATED ALWAYS AS (" + c.generated.expression.sql + ") " + oneOf(c.generated.storage ?? "VIRTUAL", ["VIRTUAL","STORED"]));
  return parts.join(" ");
}
function compileConstraint(c: Constraint): string {
  const prefix = c.name ? "CONSTRAINT " + id(c.name) + " " : "";
  switch(c.kind) {
    case "primaryKey": return prefix + "PRIMARY KEY (" + identifiers(c.columns) + ")";
    case "unique": return prefix + "UNIQUE (" + identifiers(c.columns) + ")";
    case "check": return prefix + "CHECK (" + c.expression.sql + ")";
    case "foreignKey":
      if (c.columns.length !== c.references.columns.length) throw new Error("Foreign key arity mismatch");
      return prefix + "FOREIGN KEY (" + identifiers(c.columns) + ") REFERENCES " + id(c.references.table) + " (" + identifiers(c.references.columns) + ")" + actions(c);
  }
}
export class SQLiteDialect implements SchemaDialect {
  createTable(t: TableDefinition, ifNotExists = false): string {
    const cols = Object.entries(t.columns);
    identifiers(cols.map(([name])=>name));
    const primary = cols.filter(([,c])=>c.primaryKey).length + (t.constraints??[]).filter(c=>c.kind==="primaryKey").length;
    if (primary > 1 || (t.withoutRowid && primary !== 1)) throw new Error("Invalid primary key count");
    if (t.withoutRowid && cols.some(([,c])=>c.autoIncrement)) throw new Error("AUTOINCREMENT requires rowid");
    if (t.strict && cols.some(([,c])=>c.type==="NUMERIC")) throw new Error("NUMERIC is not supported in STRICT tables");
    for (const c of t.constraints??[]) {
      if ("columns" in c && c.columns.some(name=>!Object.hasOwn(t.columns,name))) throw new Error("Unknown constraint column");
    }
    const parts = [...cols.map(([name,c])=>compileColumn(name,c)), ...(t.constraints??[]).map(compileConstraint)];
    const options = [t.withoutRowid ? "WITHOUT ROWID" : "",t.strict ? "STRICT" : ""].filter(Boolean);
    return "CREATE TABLE " + (ifNotExists?"IF NOT EXISTS ":"") + id(t.name) + " (\n  " + parts.join(",\n  ") + "\n)" + (options.length?" "+options.join(", "):"") + ";";
  }
  dropTable(table: string): string { return "DROP TABLE IF EXISTS " + id(table) + ";"; }
  renameTable(table: string,name: string): string { return "ALTER TABLE " + id(table) + " RENAME TO " + id(name) + ";"; }
  addColumn(table: string,column: string,c: ColumnDefinition): string {
    if(c.primaryKey || c.unique || c.autoIncrement || c.generated?.storage==="STORED") throw new Error("Requires table rebuild");
    if(c.nullable===false && (c.default===undefined || c.default===null) && !c.generated) throw new Error("Required column needs non-null default");
    if(c.default!==null && typeof c.default==="object") throw new Error("Expression default requires table rebuild");
    if(c.references && c.default!==undefined && c.default!==null) throw new Error("Referenced column requires NULL default");
    return "ALTER TABLE " + id(table) + " ADD COLUMN " + compileColumn(column,c) + ";";
  }
  removeColumn(table: string,column: string): string { return "ALTER TABLE " + id(table) + " DROP COLUMN " + id(column) + ";"; }
  renameColumn(table: string,column: string,name: string): string { return "ALTER TABLE " + id(table) + " RENAME COLUMN " + id(column) + " TO " + id(name) + ";"; }
  createIndex(i: IndexDefinition): string {
    identifiers(i.columns.map(c=>typeof c==="string"?c:c.column));
    return "CREATE " + (i.unique?"UNIQUE ":"") + "INDEX " + id(i.name) + " ON " + id(i.table) + " (" + i.columns.map(c=>typeof c==="string"?id(c):id(c.column)+(c.direction?" "+oneOf(c.direction,["ASC","DESC"]):"")).join(", ") + ")" + (i.where?" WHERE "+i.where.sql:"") + ";";
  }
  dropIndex(name: string): string { return "DROP INDEX IF EXISTS " + id(name) + ";"; }
  createView(v: ViewDefinition): string { return "CREATE VIEW " + id(v.name) + " AS " + v.query.sql.trim().replace(/;$/,"") + ";"; }
  dropView(name: string): string { return "DROP VIEW IF EXISTS " + id(name) + ";"; }
  createTrigger(t: TriggerDefinition): string {
    if (!t.statements.length) throw new Error("Trigger needs statements");
    return "CREATE TRIGGER " + id(t.name) + " " + oneOf(t.timing,["BEFORE","AFTER","INSTEAD OF"]) + " " + oneOf(t.event,["INSERT","UPDATE","DELETE"]) + " ON " + id(t.table) + (t.when?" WHEN "+t.when.sql:"") + " BEGIN\n" + t.statements.map(s=>s.sql.trim().replace(/;$/,"")+";").join("\n") + "\nEND;";
  }
  dropTrigger(name: string): string { return "DROP TRIGGER IF EXISTS " + id(name) + ";"; }
}
