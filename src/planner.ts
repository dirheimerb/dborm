import type { SQLiteDatabase, Migration } from "./database.ts";
import type { SqlExpression, TableDefinition } from "./types.ts";
import { schemaDrift } from "./schema-drift.ts";
import { trustedSql } from "./sql.ts";
export interface SchemaPlan { readonly statements:readonly SqlExpression[]; readonly warnings:readonly string[]; readonly blocked:readonly string[] }
/**
 * Conservative, reviewable additive-only planner. Never changes or removes an existing column.
 * Warnings list real differences only, so an in-sync schema yields an empty plan.
 * Indexes, triggers and views are not part of a table definition and are not compared.
 */
export function planAdditiveSchema(db:SQLiteDatabase,tables:readonly TableDefinition[]):SchemaPlan{
  const statements:SqlExpression[]=[],warnings:string[]=[],blocked:string[]=[];
  const existing=new Map(db.schema.getTables().map(t=>[t.name.toLowerCase(),t]));
  const seen=new Set<string>();
  for(const table of tables){
    const name=table.name.toLowerCase();
    if(seen.has(name))throw new Error("Duplicate desired table: "+table.name);
    seen.add(name);
    let desired:string;
    try{desired=db.dialect.createTable(table);}catch(e){blocked.push(table.name+": "+String(e));continue;}
    const live=existing.get(name);
    if(!live){statements.push(trustedSql(desired));continue;}
    const actual=db.schema.getColumns(table.name);
    const actualNames=new Set(actual.map(c=>c.name.toLowerCase()));
    const desiredNames=new Set(Object.keys(table.columns).map(c=>c.toLowerCase()));
    for(const [column,definition] of Object.entries(table.columns)){
      if(actualNames.has(column.toLowerCase()))continue;
      try{statements.push(trustedSql(db.dialect.addColumn(table.name,column,definition)));}catch(e){blocked.push(table.name+"."+column+": "+String(e));}
    }
    for(const c of actual)if(!desiredNames.has(c.name.toLowerCase()))warnings.push(table.name+"."+c.name+": retained existing column absent from desired schema");
    // Columns on one side only are already reported above.
    const shared=[...desiredNames].filter(c=>actualNames.has(c));
    for(const d of schemaDrift(live.sql??"",desired,shared))warnings.push(table.name+": "+d+"; manual migration required");
  }
  return {statements,warnings,blocked};
}
export function migrationFromPlan(id:string,plan:SchemaPlan):Migration{
  if(plan.blocked.length)throw new Error("Schema plan has blocked operations");
  return {id,up:plan.statements};
}
