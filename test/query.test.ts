import {test} from "node:test";
import assert from "node:assert/strict";
import {SQLiteDatabase,defineTable,column,eq,ne,gt,gte,lt,like,isNull,isNotNull,inArray,notInArray,or,and,not,between,asc,desc,count,sum,avg,excluded,raw,trustedSql,hasMany,loadMany,loadOne,planAdditiveSchema,migrationFromPlan} from "../src/index.ts";
const users=defineTable("users",{
 id:column.integer({primaryKey:true,autoIncrement:true}),
 name:column.text({nullable:false}),
 email:column.text({nullable:false,unique:true}),
 active:column.integer({nullable:false,default:1}),
 note:column.text()
});
const posts=defineTable("posts",{
 id:column.integer({primaryKey:true,autoIncrement:true}),
 userId:column.integer({nullable:false,references:{table:"users",column:"id",onDelete:"CASCADE"}}),
 title:column.text({nullable:false}),
 score:column.integer({nullable:false,default:0})
});
function withDb(work:(db:SQLiteDatabase)=>void):void{
 const db=new SQLiteDatabase(":memory:");
 try{db.schema.createTable(users);db.schema.createTable(posts);work(db);}finally{db.close();}
}
function add(db:SQLiteDatabase,name="Brad",email="brad@example.com"):number{
 return db.insert(users).values({name,email}).returning()[0]!.id;
}
test("typed CRUD and returning",()=>withDb(db=>{
 const id=add(db);
 assert.equal(db.select(users).where(eq(users.fields.id,id)).first()?.name,"Brad");
 assert.equal(db.update(users).set({name:"Bradley"}).where(eq(users.fields.id,id)).returning()[0]?.name,"Bradley");
 assert.equal(db.delete(users).where(eq(users.fields.id,id)).returning()[0]?.id,id);
 assert.equal(db.select(users).all().length,0);
}));
test("SQL injection values remain parameters",()=>withDb(db=>{
 const value="Robert'); DROP TABLE users;--";
 db.insert(users).values({name:value,email:"a@b"}).run();
 const q=db.select(users).where(eq(users.fields.name,value));
 assert.ok(!q.toSQL().sql.includes(value));assert.deepEqual(q.toSQL().parameters,[value]);
 assert.equal(q.first()?.name,value);assert.equal(db.schema.tableExists("users"),true);
}));
test("filters, null semantics, empty IN, pagination and immutable query branches",()=>withDb(db=>{
 db.insert(users).values([{name:"Alpha",email:"a@b",note:null},{name:"Beta",email:"b@b",note:"test"},{name:"Gamma",email:"g@b",note:null}]).run();
 const f=users.fields,base=db.select(users);
 assert.equal(base.where(eq(f.note,null)).all().length,2);
 assert.equal(base.where(ne(f.note,null)).all().length,1);
 assert.equal(base.where(and(isNull(f.note),or(like(f.name,"A%"),like(f.name,"G%")))).all().length,2);
 assert.equal(base.where(and(isNotNull(f.note),not(like(f.name,"A%")))).all().length,1);
 assert.equal(base.where(inArray(f.id,[])).all().length,0);
 assert.equal(base.where(notInArray(f.id,[])).all().length,3);
 assert.equal(base.where(between(f.id,1,2)).all().length,2);
 assert.equal(base.where(and(gt(f.id,1),gte(f.id,2),lt(f.id,3))).first()?.name,"Beta");
 assert.equal(base.orderBy(asc(f.id)).offset(1).limit(1).first()?.name,"Beta");
 assert.equal(base.orderBy(desc(f.id)).first()?.name,"Gamma");
 assert.equal(base.all().length,3);
 assert.throws(()=>base.limit(-1));
}));
test("guarded update/delete and bulk insert",()=>withDb(db=>{
 db.insert(users).values([{name:"a",email:"a@b"},{name:"b",email:"b@b"}]).run();
 assert.throws(()=>db.update(users).set({name:"oops"}).run(),/Unsafe/);
 assert.throws(()=>db.delete(users).run(),/Unsafe/);
 assert.throws(()=>db.update(users).set({}).allowAll().run(),/No values/);
 assert.throws(()=>db.insert(users).values([{name:"c",email:"c@b"},{name:"d",email:"d@b",note:"x"}]).run(),/matching/);
 db.update(users).set({active:0}).allowAll().run();
 assert.equal(db.select(users).where(eq(users.fields.active,0)).all().length,2);
 db.delete(users).allowAll().run();assert.equal(db.select(users).all().length,0);
}));
test("upsert and conflict ignore",()=>withDb(db=>{
 add(db);db.insert(users).values({name:"ignored",email:"brad@example.com"}).onConflictDoNothing("email").run();
 assert.equal(db.select(users).first()?.name,"Brad");
 const result=db.insert(users).values({name:"Updated",email:"brad@example.com"}).onConflictDoUpdate(["email"],{name:excluded(users.fields.name)}).returning();
 assert.equal(result[0]?.name,"Updated");assert.equal(db.select(users).all().length,1);
}));
test("inner and left joins, grouped aggregates, alias projection",()=>withDb(db=>{
 const a=add(db),b=add(db,"Other","other@b");
 db.insert(posts).values([{userId:a,title:"One",score:10},{userId:a,title:"Two",score:20}]).run();
 const joined=db.select(users).innerJoin(posts,eq(users.fields.id,posts.fields.userId)).fields({user:users.fields.name,title:posts.fields.title}).orderBy(asc(posts.fields.id)).all();
 assert.deepEqual(joined.map(x=>[x.user,x.title]),[["Brad","One"],["Brad","Two"]]);
 const summary=db.select(users).leftJoin(posts,eq(users.fields.id,posts.fields.userId)).fields({id:users.fields.id,total:count(posts.fields.id),score:sum(posts.fields.score),mean:avg(posts.fields.score)}).groupBy(users.fields.id).orderBy(asc(users.fields.id)).all();
 assert.deepEqual(summary.map(x=>[x.id,x.total,x.score,x.mean]),[[a,2,30,15],[b,0,null,null]]);
 const filtered=db.select(posts).fields({user:posts.fields.userId,total:count()}).groupBy(posts.fields.userId).having(gt(count(),1)).all();
 assert.equal(filtered[0]?.total,2);
 assert.equal(db.select(posts).fields({user:posts.fields.userId}).distinct().all().length,1);
}));
test("bound expressions preserve SQL placeholder order",()=>withDb(db=>{
 add(db);const p=db.select(users).fields({label:raw<string>(trustedSql("name || ?"),["!"])}).where(eq(users.fields.id,1)).limit(1);
 assert.deepEqual(p.toSQL().parameters,["!",1,1]);assert.equal(p.first()?.label,"Brad!");
}));
test("relation loaders batch children and resolve parent",()=>withDb(db=>{
 const id=add(db);add(db,"Other","other@b");db.insert(posts).values({userId:id,title:"One"}).run();
 const relation=hasMany(users,posts,"id","userId");
 const loaded=loadMany(db,relation,db.select(users).orderBy(asc(users.fields.id)).all());
 assert.equal(loaded[0]?.children[0]?.title,"One");assert.equal(loaded[1]?.children.length,0);
 assert.equal(loadOne(db,relation,db.select(posts).first()!)?.name,"Brad");
}));
test("additive schema plan is inspectable, non-destructive and executable through migrations",()=>withDb(db=>{
 const next=defineTable("users",{...users.columns,phone:column.text()});
 const plan=planAdditiveSchema(db,[next]);assert.equal(plan.statements.length,1);assert.equal(plan.blocked.length,0);
 assert.equal(db.schema.columnExists("users","phone"),false);
 db.migrate([migrationFromPlan("001_phone",plan)]);assert.equal(db.schema.columnExists("users","phone"),true);
 const smaller=defineTable("users",{id:users.columns.id,name:users.columns.name});
 const diff=planAdditiveSchema(db,[smaller]);assert.equal(diff.statements.length,0);assert.ok(diff.warnings.some(w=>w.includes("phone")));
 const invalid=defineTable("users",{...next.columns,required:column.text({nullable:false})});
 const blocked=planAdditiveSchema(db,[invalid]);assert.equal(blocked.blocked.length,1);assert.throws(()=>migrationFromPlan("002_bad",blocked));
}));
test("transaction with ORM queries rolls back as a unit",()=>withDb(db=>{
 assert.throws(()=>db.transaction(()=>{add(db);db.insert(posts).values({userId:999,title:"bad"}).run();}));
 assert.equal(db.select(users).all().length,0);
}));
