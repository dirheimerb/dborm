import type { SQLiteDatabase, Migration } from "./database.ts";
import type { SqlExpression, TableDefinition } from "./types.ts";
import { trustedSql } from "./sql.ts";
export interface SchemaPlan { readonly statements:readonly SqlExpression[]; readonly warnings:readonly string[]; readonly blocked:readonly string[] }
/** Conservative, reviewable additive-only planner. Never changes or removes an existing column. */
export function planAdditiveSchema(db:SQLiteDatabase,tables:readonly TableDefinition[]):SchemaPlan{
  const statements:SqlExpression[]=[],warnings:string[]=[],blocked:string[]=[];
  const existing=new Map(db.schema.getTables().map(t=>[t.name.toLowerCase(),t]));
  const seen=new Set<string>();
  for(const table of tables){
    const name=table.name.toLowerCase();
    if(seen.has(name))throw new Error("Duplicate desired table: "+table.name);
    seen.add(name);
    if(!existing.has(name)){
      try{statements.push(trustedSql(db.dialect.createTable(table)));}catch(e){blocked.push(table.name+": "+String(e));}
      continue;
    }
    const actual=db.schema.getColumns(table.name);
    const byName=new Map(actual.map(c=>[c.name.toLowerCase(),c]));
    const desiredNames=new Set(Object.keys(table.columns).map(c=>c.toLowerCase()));
    for(const [column,definition] of Object.entries(table.columns)){
      const current=byName.get(column.toLowerCase());
      if(!current){
        try{statements.push(trustedSql(db.dialect.addColumn(table.name,column,definition)));}catch(e){blocked.push(table.name+"."+column+": "+String(e));}
      }else{
        if(current.type.toUpperCase()!==definition.type)warnings.push(table.name+"."+column+": data type differs; manual migration required");
        if((current.hidden!==0)!==Boolean(definition.generated))warnings.push(table.name+"."+column+": generated-column definition differs");
        if(definition.nullable===false&&current.notnull!==1&&current.pk===0)warnings.push(table.name+"."+column+": nullability differs");
      }
    }
    for(const c of actual)if(!desiredNames.has(c.name.toLowerCase()))warnings.push(table.name+"."+c.name+": retained existing column absent from desired schema");
    warnings.push(table.name+": existing defaults, constraints, indexes, triggers, and generated expressions require manual comparison");
  }
  return {statements,warnings,blocked};
}
export function migrationFromPlan(id:string,plan:SchemaPlan):Migration{
  if(plan.blocked.length)throw new Error("Schema plan has blocked operations");
  return {id,up:plan.statements};
}
