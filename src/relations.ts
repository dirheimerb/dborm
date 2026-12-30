import type { DatabaseAdapter } from "./database.ts";
import { eq, inArray, type Expression } from "./expressions.ts";
import type { Columns, SelectRow, TableModel } from "./model.ts";
import { select } from "./query.ts";
type Key=string|number|bigint;
type ScalarKeys<C extends Columns>={ [K in keyof C&string]: Exclude<SelectRow<C>[K],null> extends Key?K:never }[keyof C&string];
export interface Relation<P extends Columns,C extends Columns,PK extends ScalarKeys<P>,CK extends ScalarKeys<C>> {
  readonly parent:TableModel<P>;
  readonly child:TableModel<C>;
  readonly parentKey:PK;
  readonly childKey:CK;
}
/** Explicit metadata for one-to-many lookup. BLOB keys are not supported. */
export function hasMany<P extends Columns,C extends Columns,PK extends ScalarKeys<P>,CK extends ScalarKeys<C>>(
  parent:TableModel<P>,child:TableModel<C>,parentKey:PK,childKey:CK
):Relation<P,C,PK,CK>{
  if(!Object.hasOwn(parent.columns,parentKey)||!Object.hasOwn(child.columns,childKey))throw new Error("Unknown relation key");
  return Object.freeze({parent,child,parentKey,childKey});
}
function scalar(value:unknown):value is Key{return typeof value==="string"||typeof value==="number"||typeof value==="bigint";}
/** Match keys in JavaScript the way SQLite's IN does with the child column's collation. */
function matchKey(value:Key,collate:string|undefined):Key{
  if(typeof value==="number")return Number.isInteger(value)?BigInt(value):value;
  if(typeof value==="bigint")return value;
  if(collate==="NOCASE")return value.replace(/[A-Z]/g,c=>c.toLowerCase());
  return collate==="RTRIM"?value.replace(/ +$/,""):value;
}
export function loadMany<P extends Columns,C extends Columns,PK extends ScalarKeys<P>,CK extends ScalarKeys<C>>(
  db:DatabaseAdapter,relation:Relation<P,C,PK,CK>,parents:readonly SelectRow<P>[]
):Array<{parent:SelectRow<P>;children:SelectRow<C>[]}>{
  const keys=[...new Set(parents.map(p=>p[relation.parentKey]).filter(scalar))] as Key[];
  const grouped=new Map<Key,SelectRow<C>[]>();
  const collate=relation.child.columns[relation.childKey]?.collate;
  // Batch conservatively below SQLite's usual bound-variable limit.
  for(let i=0;i<keys.length;i+=500){
    const ref=relation.child.fields[relation.childKey] as unknown as Expression<Key|null>;
    for(const row of select(db,relation.child).where(inArray(ref,keys.slice(i,i+500))).all() as SelectRow<C>[]){
      const value=row[relation.childKey];
      if(!scalar(value))continue;
      const key=matchKey(value,collate);
      const list=grouped.get(key)??[];list.push(row);grouped.set(key,list);
    }
  }
  return parents.map(parent=>{const key=parent[relation.parentKey];return {parent,children:scalar(key)?grouped.get(matchKey(key,collate))??[]:[]};});
}
export function loadOne<P extends Columns,C extends Columns,PK extends ScalarKeys<P>,CK extends ScalarKeys<C>>(
  db:DatabaseAdapter,relation:Relation<P,C,PK,CK>,child:SelectRow<C>
):SelectRow<P>|undefined{
  const key=child[relation.childKey];
  if(!scalar(key))return undefined;
  const ref=relation.parent.fields[relation.parentKey] as unknown as Expression<Key|null>;
  return select(db,relation.parent).where(eq(ref,key)).first() as SelectRow<P>|undefined;
}
