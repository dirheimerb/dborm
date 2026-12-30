// Compile-time contract tests. This file is typechecked, not executed.
import {SQLiteDatabase,defineTable,column,eq,type InferSelect,type InferInsert,trustedSql} from "../src/index.ts";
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
const selection:InferSelect<typeof users>|undefined=db.select(users).first();
const name: string|undefined=selection?.name;
const note:string|null|undefined=selection?.note;
const projection=db.select(users).fields({name:users.fields.name}).first();
const selected:string|undefined=projection?.name;
// @ts-expect-error not selected
projection?.id;
void [name,note,selected];
