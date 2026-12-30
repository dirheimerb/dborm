// Compile-time contract tests. This file is typechecked, not executed.
import {SQLiteDatabase,defineTable,column,eq,alias,count,inQuery,type InferSelect,type InferInsert,trustedSql} from "../src/index.ts";
const users=defineTable("users",{id:column.integer({primaryKey:true,autoIncrement:true}),name:column.text({nullable:false}),note:column.text(),derived:column.text({generated:{expression:trustedSql("name")}})});
declare const db:SQLiteDatabase;
const row:InferInsert<typeof users>={name:"Brad"};
db.insert(users).values(row);
// @ts-expect-error required name
db.insert(users).values({});
// @ts-expect-error incompatible column type
db.insert(users).values({name:42});
// @ts-expect-error generated column cannot be written
db.update(users).set({derived:"not writable"});
// @ts-expect-error unknown column
db.update(users).set({typo:1});
// @ts-expect-error incompatible comparison value
eq(users.fields.id,"invalid");
const pets=defineTable("pets",{ownerId:column.integer(),label:column.text()});
eq(users.fields.id,pets.fields.ownerId);
eq(pets.fields.ownerId,users.fields.id);
// @ts-expect-error nullable column of another type
eq(users.fields.id,pets.fields.label);
// @ts-expect-error null value for a non-null column
eq(users.fields.id,null);
const selection:InferSelect<typeof users>|undefined=db.select(users).first();
const name: string|undefined=selection?.name;
const note:string|null|undefined=selection?.note;
const projection=db.select(users).fields({name:users.fields.name}).first();
const selected:string|undefined=projection?.name;
// @ts-expect-error not selected
projection?.id;
const inserted:number=db.transaction(()=>1);
db.transaction(()=>{});
db.transaction(()=>{throw new Error("always");});
// @ts-expect-error async callbacks cannot be transactional
db.transaction(async()=>1);
// @ts-expect-error promise-returning callbacks cannot be transactional
db.transaction(()=>Promise.resolve(1));
void [name,note,selected,inserted];
const tasks=defineTable("tasks",{id:column.integer({primaryKey:true}),ownerId:column.integer(),done:column.boolean({nullable:false}),due:column.timestamp(),tags:column.json<string[]>()({nullable:false}),size:column.bigint({nullable:false})});
db.insert(tasks).values({done:true,tags:["a"],size:1n});
// @ts-expect-error wrong JSON value type
db.insert(tasks).values({done:true,tags:[1],size:1n});
// @ts-expect-error boolean columns do not accept numbers
eq(tasks.fields.done,1);
const joined=db.select(users).leftJoin(tasks,eq(tasks.fields.ownerId,users.fields.id)).fields({name:users.fields.name,done:tasks.fields.done,total:count()}).first()!;
const joinedName:string=joined.name,total:number=joined.total,done:boolean|null=joined.done;
// @ts-expect-error left-joined columns may be null
const notNull:boolean=joined.done;
const manager=alias(users,"manager");
const pair=db.select(users).leftJoin(manager,eq(users.fields.id,manager.fields.id)).fields({a:users.fields.name,b:manager.fields.name}).first()!;
const left:string=pair.a;
// @ts-expect-error the aliased side may be null
const right:string=pair.b;
// @ts-expect-error aliases are read-only
db.insert(manager);
// @ts-expect-error subquery column type must match
inQuery(users.fields.id,db.select(users).fields({name:users.fields.name}));
const due:Date|null|undefined=db.select(tasks).first()?.due;
const id:number|undefined=db.delete(tasks).allowAll().returning({id:tasks.fields.id})[0]?.id;
void [joinedName,total,done,notNull,left,right,due,id];
