import type { Binding, ColumnMode, SqlExpression } from "./types.ts";
import { encode } from "./codec.ts";
import { identifier } from "./sql.ts";
const expressionBrand = Symbol("orm.expression");
export interface Expression<T = unknown> {
  readonly [expressionBrand]: true;
  readonly sql: string;
  readonly parameters: readonly Binding[];
  readonly valueType?: T;
  /** Conversion applied to compared values and to results. */
  readonly mode?: ColumnMode;
}
export type Predicate = Expression<number>;
export interface Sort { readonly expression: Expression; readonly direction: "ASC" | "DESC"; }
export function expression<T = unknown>(sql:string,parameters:readonly Binding[]=[],mode?:ColumnMode): Expression<T> {
  return Object.freeze({[expressionBrand]:true as const,sql,parameters:Object.freeze([...parameters]),...(mode?{mode}:{})});
}
export function isExpression(value:unknown): value is Expression {
  return typeof value==="object" && value!==null && expressionBrand in value;
}
/** Trusted SQL escape hatch; bind any runtime values. */
export function raw<T = Binding>(sql:SqlExpression,parameters:readonly Binding[]=[],mode?:ColumnMode):Expression<T>{
  return expression<T>(sql.sql,parameters,mode);
}
/** Values must match the column type; expressions may also be nullable, e.g. an optional foreign key. */
type Operand<T> = NoInfer<T>|Expression<NoInfer<T>|null>;
function comparison<T>(a:Expression<T>,op:string,b:Operand<T>):Predicate {
  const rhs=isExpression(b)?b:expression("?",[encode(a.mode,b)]);
  return expression<number>("("+a.sql+" "+op+" "+rhs.sql+")",[...a.parameters,...rhs.parameters]);
}
export const eq=<T>(a:Expression<T>,b:Operand<T>):Predicate=>b===null?isNull(a):comparison(a,"=",b);
export const ne=<T>(a:Expression<T>,b:Operand<T>):Predicate=>b===null?isNotNull(a):comparison(a,"<>",b);
export const gt=<T>(a:Expression<T>,b:Operand<T>):Predicate=>comparison(a,">",b);
export const gte=<T>(a:Expression<T>,b:Operand<T>):Predicate=>comparison(a,">=",b);
export const lt=<T>(a:Expression<T>,b:Operand<T>):Predicate=>comparison(a,"<",b);
export const lte=<T>(a:Expression<T>,b:Operand<T>):Predicate=>comparison(a,"<=",b);
export const like=(a:Expression<string|null>,b:string):Predicate=>comparison(a,"LIKE",b);
export const isNull=(a:Expression):Predicate=>expression<number>("("+a.sql+" IS NULL)",a.parameters);
export const isNotNull=(a:Expression):Predicate=>expression<number>("("+a.sql+" IS NOT NULL)",a.parameters);
export function and(...items:readonly Predicate[]):Predicate{
  if(!items.length)throw new Error("AND requires predicates");
  return expression<number>("("+items.map(x=>x.sql).join(" AND ")+")",items.flatMap(x=>x.parameters));
}
export function or(...items:readonly Predicate[]):Predicate{
  if(!items.length)throw new Error("OR requires predicates");
  return expression<number>("("+items.map(x=>x.sql).join(" OR ")+")",items.flatMap(x=>x.parameters));
}
export const not=(x:Predicate):Predicate=>expression<number>("(NOT "+x.sql+")",x.parameters);
export function inArray<T>(a:Expression<T>,values:readonly NonNullable<NoInfer<T>>[]):Predicate{
  if(!values.length)return expression<number>("(0 = 1)");
  return expression<number>("("+a.sql+" IN ("+values.map(()=>"?").join(", ")+"))",[...a.parameters,...values.map(v=>encode(a.mode,v))]);
}
export const notInArray=<T>(a:Expression<T>,values:readonly NonNullable<NoInfer<T>>[]):Predicate=>not(inArray(a,values));
interface Subquery<R = unknown> { toSQL(): { readonly sql:string; readonly parameters:readonly Binding[] }; all(): R[] }
/** Outer columns may be used inside the subquery; alias() a table that appears in both. */
export function exists(query:Subquery):Predicate{const q=query.toSQL();return expression<number>("EXISTS ("+q.sql+")",q.parameters);}
/** The subquery must select exactly one column. */
export function inQuery<T>(a:Expression<T>,query:Subquery<Record<string,NoInfer<T>|null>>):Predicate{
  const q=query.toSQL();
  return expression<number>("("+a.sql+" IN ("+q.sql+"))",[...a.parameters,...q.parameters]);
}
export const between=<T>(a:Expression<T>,lower:NoInfer<T>,upper:NoInfer<T>):Predicate=>and(gte(a,lower),lte(a,upper));
export const asc=(a:Expression):Sort=>({expression:a,direction:"ASC"});
export const desc=(a:Expression):Sort=>({expression:a,direction:"DESC"});
export const count=(a?:Expression):Expression<number>=>expression<number>("COUNT("+(a?.sql??"*")+")",a?.parameters??[]);
export const countDistinct=(a:Expression):Expression<number>=>expression<number>("COUNT(DISTINCT "+a.sql+")",a.parameters);
export const sum=(a:Expression<number|null>):Expression<number|null>=>expression<number|null>("SUM("+a.sql+")",a.parameters);
export const avg=(a:Expression<number|null>):Expression<number|null>=>expression<number|null>("AVG("+a.sql+")",a.parameters);
export const min=<T>(a:Expression<T>):Expression<T|null>=>expression<T|null>("MIN("+a.sql+")",a.parameters,a.mode);
export const max=<T>(a:Expression<T>):Expression<T|null>=>expression<T|null>("MAX("+a.sql+")",a.parameters,a.mode);
export const excluded=<T>(a:Expression<T>&{name:string}):Expression<T>=>expression<T>("excluded."+identifier(a.name),[],a.mode);
