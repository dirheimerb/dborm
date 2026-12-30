import type { Binding, SqlExpression } from "./types.ts";
import { identifier } from "./sql.ts";
const expressionBrand = Symbol("orm.expression");
export interface Expression<T extends Binding = Binding> {
  readonly [expressionBrand]: true;
  readonly sql: string;
  readonly parameters: readonly Binding[];
  readonly valueType?: T;
}
export type Predicate = Expression<number>;
export interface Sort { readonly expression: Expression; readonly direction: "ASC" | "DESC"; }
export function expression<T extends Binding = Binding>(sql:string,parameters:readonly Binding[]=[]): Expression<T> {
  return Object.freeze({[expressionBrand]:true as const,sql,parameters:Object.freeze([...parameters])});
}
export function isExpression(value:unknown): value is Expression {
  return typeof value==="object" && value!==null && expressionBrand in value;
}
/** Trusted SQL escape hatch; bind any runtime values. */
export function raw<T extends Binding = Binding>(sql:SqlExpression,parameters:readonly Binding[]=[]):Expression<T>{
  return expression<T>(sql.sql,parameters);
}
function val<T extends Binding>(value:T|Expression<T>):Expression<T> {
  return isExpression(value)?value as Expression<T>:expression<T>("?",[value as T]);
}
function comparison<T extends Binding>(a:Expression<T>,op:string,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate {
  const rhs=val(b);
  return expression<number>("("+a.sql+" "+op+" "+rhs.sql+")",[...a.parameters,...rhs.parameters]);
}
export const eq=<T extends Binding>(a:Expression<T>,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate=>b===null?isNull(a):comparison(a,"=",b);
export const ne=<T extends Binding>(a:Expression<T>,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate=>b===null?isNotNull(a):comparison(a,"<>",b);
export const gt=<T extends Binding>(a:Expression<T>,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate=>comparison(a,">",b);
export const gte=<T extends Binding>(a:Expression<T>,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate=>comparison(a,">=",b);
export const lt=<T extends Binding>(a:Expression<T>,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate=>comparison(a,"<",b);
export const lte=<T extends Binding>(a:Expression<T>,b:NoInfer<T>|Expression<NoInfer<T>>):Predicate=>comparison(a,"<=",b);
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
export function inArray<T extends Binding>(a:Expression<T>,values:readonly NonNullable<NoInfer<T>>[]):Predicate{
  if(!values.length)return expression<number>("(0 = 1)");
  return expression<number>("("+a.sql+" IN ("+values.map(()=>"?").join(", ")+"))",[...a.parameters,...values]);
}
export const notInArray=<T extends Binding>(a:Expression<T>,values:readonly NonNullable<NoInfer<T>>[]):Predicate=>not(inArray(a,values));
export const between=<T extends Binding>(a:Expression<T>,lower:NoInfer<T>,upper:NoInfer<T>):Predicate=>and(gte(a,lower),lte(a,upper));
export const asc=(a:Expression):Sort=>({expression:a,direction:"ASC"});
export const desc=(a:Expression):Sort=>({expression:a,direction:"DESC"});
export const count=(a?:Expression):Expression<number>=>expression<number>("COUNT("+(a?.sql??"*")+")",a?.parameters??[]);
export const countDistinct=(a:Expression):Expression<number>=>expression<number>("COUNT(DISTINCT "+a.sql+")",a.parameters);
export const sum=(a:Expression<number|null>):Expression<number|null>=>expression<number|null>("SUM("+a.sql+")",a.parameters);
export const avg=(a:Expression<number|null>):Expression<number|null>=>expression<number|null>("AVG("+a.sql+")",a.parameters);
export const min=<T extends Binding>(a:Expression<T>):Expression<T|null>=>expression<T|null>("MIN("+a.sql+")",a.parameters);
export const max=<T extends Binding>(a:Expression<T>):Expression<T|null>=>expression<T|null>("MAX("+a.sql+")",a.parameters);
export const excluded=<T extends Binding>(a:Expression<T>&{name:string}):Expression<T>=>expression<T>("excluded."+identifier(a.name));
