import type { Binding } from "./types.ts";
import type { DatabaseAdapter, Row } from "./database.ts";
import type { Columns, InsertRow, SelectRow, TableModel, UpdateRow } from "./model.ts";
import { and, isExpression, type Expression, type Predicate, type Sort } from "./expressions.ts";
import { identifier as id, identifiers } from "./sql.ts";
export interface CompiledQuery { readonly sql:string; readonly parameters:readonly Binding[] }
type Projection=Readonly<Record<string,Expression>>;
type Projected<P extends Projection>={-readonly[K in keyof P]:P[K] extends Expression<infer T>?T:never};
type Nullable<R extends Row>={ [K in keyof R]:R[K]|null };
type Join={type:"INNER"|"LEFT";table:string;on:Predicate};
interface SelectState {table:string; projection?:Projection; joins:readonly Join[]; where?:Predicate; groups:readonly Expression[]; having?:Predicate; orders:readonly Sort[]; limit?:number; offset?:number; distinct:boolean}
function page(n:number):number {if(!Number.isSafeInteger(n)||n<0)throw new Error("Invalid pagination");return n;}
export class SelectBuilder<R extends Row,L extends boolean=false> {
  constructor(privateAdapter:DatabaseAdapter,state:SelectState){this.adapter=privateAdapter;this.state=state;}
  private readonly adapter:DatabaseAdapter;
  private readonly state:SelectState;
  private next(patch:Partial<SelectState>):SelectBuilder<R,L>{return new SelectBuilder(this.adapter,{...this.state,...patch});}
  fields<const P extends Projection>(projection:P):SelectBuilder<L extends true?Nullable<Projected<P>>:Projected<P>,L>{
    if(!Object.keys(projection).length)throw new Error("Projection must not be empty");
    return new SelectBuilder(this.adapter,{...this.state,projection});
  }
  where(predicate:Predicate):SelectBuilder<R,L>{return this.next({where:this.state.where?and(this.state.where,predicate):predicate});}
  innerJoin<C extends Columns>(table:TableModel<C>,on:Predicate):SelectBuilder<R,L>{return this.next({joins:[...this.state.joins,{type:"INNER",table:table.name,on}]});}
  leftJoin<C extends Columns>(table:TableModel<C>,on:Predicate):SelectBuilder<Nullable<R>,true>{return new SelectBuilder(this.adapter,{...this.state,joins:[...this.state.joins,{type:"LEFT",table:table.name,on}]});}
  groupBy(...groups:readonly Expression[]):SelectBuilder<R,L>{return this.next({groups});}
  having(predicate:Predicate):SelectBuilder<R,L>{return this.next({having:predicate});}
  orderBy(...orders:readonly Sort[]):SelectBuilder<R,L>{return this.next({orders});}
  limit(n:number):SelectBuilder<R,L>{return this.next({limit:page(n)});}
  offset(n:number):SelectBuilder<R,L>{return this.next({offset:page(n)});}
  distinct():SelectBuilder<R,L>{return this.next({distinct:true});}
  toSQL():CompiledQuery{
    const s=this.state,parameters:Binding[]=[];
    const use=(e:Expression):string=>{parameters.push(...e.parameters);return e.sql;};
    let sql="SELECT "+(s.distinct?"DISTINCT ":"")+(s.projection?Object.entries(s.projection).map(([alias,e])=>use(e)+" AS "+id(alias)).join(", "):id(s.table)+".*")+" FROM "+id(s.table);
    for(const j of s.joins)sql+=" "+j.type+" JOIN "+id(j.table)+" ON "+use(j.on);
    if(s.where)sql+=" WHERE "+use(s.where);
    if(s.groups.length)sql+=" GROUP BY "+s.groups.map(use).join(", ");
    if(s.having)sql+=" HAVING "+use(s.having);
    if(s.orders.length)sql+=" ORDER BY "+s.orders.map(o=>use(o.expression)+(o.direction==="DESC"?" DESC":" ASC")).join(", ");
    if(s.limit!==undefined){sql+=" LIMIT ?";parameters.push(s.limit);}
    else if(s.offset!==undefined)sql+=" LIMIT -1";
    if(s.offset!==undefined){sql+=" OFFSET ?";parameters.push(s.offset);}
    return {sql,parameters};
  }
  all():R[]{const q=this.toSQL();return this.adapter.query<R>(q.sql,q.parameters);}
  first():R|undefined{return this.limit(1).all()[0];}
  execute():R[]{return this.all();}
}
export function select<C extends Columns>(adapter:DatabaseAdapter,table:TableModel<C>):SelectBuilder<SelectRow<C>>{
  return new SelectBuilder(adapter,{table:table.name,joins:[],groups:[],orders:[],distinct:false});
}
type MutationResult=ReturnType<DatabaseAdapter["execute"]>;
type SetValues<C extends Columns>={ [K in keyof UpdateRow<C>]?: UpdateRow<C>[K]|Expression<Exclude<UpdateRow<C>[K],undefined>> };
function checkedEntries<C extends Columns>(table:TableModel<C>,data:object):[string,Binding|Expression][]{
  return Object.entries(data).filter(([,v])=>v!==undefined).map(([key,value])=>{
    if(!Object.hasOwn(table.columns,key)||table.columns[key]?.generated)throw new Error("Unknown or generated column: "+key);
    if(!isExpression(value)&&value!==null&&typeof value!=="string"&&typeof value!=="number"&&typeof value!=="bigint"&&!(value instanceof Uint8Array))throw new Error("Unsupported SQL binding for "+key);
    if(typeof value==="number"&&!Number.isFinite(value))throw new Error("Non-finite SQL value for "+key);
    return [key,value as Binding|Expression];
  });
}
function useValue(value:Binding|Expression,parameters:Binding[]):string{
  if(isExpression(value)){parameters.push(...value.parameters);return value.sql;}
  parameters.push(value);return "?";
}
function assignments<C extends Columns>(table:TableModel<C>,values:object,parameters:Binding[]):string{
  const entries=checkedEntries(table,values);
  if(!entries.length)throw new Error("No values to update");
  return entries.map(([key,value])=>id(key)+" = "+useValue(value,parameters)).join(", ");
}
type Conflict<C extends Columns>={target:readonly (keyof C&string)[];update?:SetValues<C>};
export class InsertBuilder<C extends Columns> {
  private readonly adapter:DatabaseAdapter;private readonly table:TableModel<C>;private readonly rows:readonly InsertRow<C>[];private readonly conflict:Conflict<C>|undefined;
  constructor(adapter:DatabaseAdapter,table:TableModel<C>,rows:readonly InsertRow<C>[]=[],conflict?:Conflict<C>){this.adapter=adapter;this.table=table;this.rows=rows;this.conflict=conflict;}
  values(row:InsertRow<C>|readonly InsertRow<C>[]):InsertBuilder<C>{
    return new InsertBuilder(this.adapter,this.table,(Array.isArray(row)?row:[row]) as readonly InsertRow<C>[],this.conflict);
  }
  onConflictDoNothing(...target:readonly (keyof C&string)[]):InsertBuilder<C>{return new InsertBuilder(this.adapter,this.table,this.rows,{target});}
  onConflictDoUpdate(target:readonly (keyof C&string)[],update:SetValues<C>):InsertBuilder<C>{if(!target.length)throw new Error("Conflict target required");return new InsertBuilder(this.adapter,this.table,this.rows,{target,update});}
  toSQL(returning=false):CompiledQuery{
    if(!this.rows.length)throw new Error("Insert requires values");
    const data=this.rows.map(r=>new Map(checkedEntries(this.table,r)));
    const keys=[...data[0]!.keys()],parameters:Binding[]=[];
    if(data.some(r=>r.size!==keys.length||keys.some(k=>!r.has(k))))throw new Error("Bulk insert requires matching columns");
    let sql="INSERT INTO "+id(this.table.name);
    if(!keys.length){if(data.length!==1||this.conflict)throw new Error("DEFAULT VALUES requires a single row without upsert");sql+=" DEFAULT VALUES";}
    else sql+=" ("+identifiers(keys)+") VALUES "+data.map(r=>"("+keys.map(k=>useValue(r.get(k)!,parameters)).join(", ")+")").join(", ");
    if(this.conflict){
      const c=this.conflict;
      if(c.target.some(k=>!Object.hasOwn(this.table.columns,k)))throw new Error("Unknown conflict target");
      sql+=" ON CONFLICT"+(c.target.length?" ("+identifiers(c.target)+")":"")+(c.update?" DO UPDATE SET "+assignments(this.table,c.update,parameters):" DO NOTHING");
    }
    return {sql:sql+(returning?" RETURNING *":""),parameters};
  }
  run():MutationResult{const q=this.toSQL();return this.adapter.execute(q.sql,q.parameters);}
  execute():MutationResult{return this.run();}
  returning():SelectRow<C>[]{const q=this.toSQL(true);return this.adapter.query<SelectRow<C>>(q.sql,q.parameters);}
}
export class MutationBuilder<C extends Columns> {
  private readonly adapter:DatabaseAdapter;private readonly table:TableModel<C>;private readonly kind:"UPDATE"|"DELETE";
  private readonly data:SetValues<C>|undefined;private readonly condition:Predicate|undefined;private readonly unrestricted:boolean;
  constructor(adapter:DatabaseAdapter,table:TableModel<C>,kind:"UPDATE"|"DELETE",data?:SetValues<C>,condition?:Predicate,unrestricted=false){this.adapter=adapter;this.table=table;this.kind=kind;this.data=data;this.condition=condition;this.unrestricted=unrestricted;}
  set(data:SetValues<C>):MutationBuilder<C>{if(this.kind!=="UPDATE")throw new Error("DELETE cannot set values");return new MutationBuilder(this.adapter,this.table,this.kind,data,this.condition,this.unrestricted);}
  where(condition:Predicate):MutationBuilder<C>{return new MutationBuilder(this.adapter,this.table,this.kind,this.data,this.condition?and(this.condition,condition):condition,this.unrestricted);}
  allowAll():MutationBuilder<C>{return new MutationBuilder(this.adapter,this.table,this.kind,this.data,this.condition,true);}
  toSQL(returning=false):CompiledQuery{
    if(!this.condition&&!this.unrestricted)throw new Error("Unsafe mutation: add where() or explicitly allowAll()");
    const parameters:Binding[]=[];
    let sql=this.kind==="DELETE"?"DELETE FROM "+id(this.table.name):"UPDATE "+id(this.table.name)+" SET "+assignments(this.table,this.data??{},parameters);
    if(this.condition){sql+=" WHERE "+this.condition.sql;parameters.push(...this.condition.parameters);}
    return {sql:sql+(returning?" RETURNING *":""),parameters};
  }
  run():MutationResult{const q=this.toSQL();return this.adapter.execute(q.sql,q.parameters);}
  execute():MutationResult{return this.run();}
  returning():SelectRow<C>[]{const q=this.toSQL(true);return this.adapter.query<SelectRow<C>>(q.sql,q.parameters);}
}
