import { test } from "node:test";
import assert from "node:assert/strict";
import { SQLiteDatabase, SQLiteDialect, trustedSql } from "../src/index.ts";
import type { TableDefinition } from "../src/index.ts";
const users:TableDefinition={name:"users",columns:{
  id:{type:"INTEGER",primaryKey:true,autoIncrement:true},
  name:{type:"TEXT",nullable:false},
  active:{type:"INTEGER",default:true}
}};
function withDb(work:(db:SQLiteDatabase)=>void):void {
  const db=new SQLiteDatabase(":memory:");
  try { work(db); } finally { db.close(); }
}
test("compiler escapes identifiers and default values",()=>withDb(db=>{
  const table:TableDefinition={name:'odd"name',columns:{"a b":{type:"TEXT",default:"O'Brien"}}};
  db.schema.createTable(table);
  db.exec('INSERT INTO "odd""name" DEFAULT VALUES');
  assert.equal(db.query('SELECT "a b" FROM "odd""name"')[0]?.["a b"],"O'Brien");
}));
test("table and column DDL with inspection",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.addColumn("users","email",{type:"TEXT"});
  assert.equal(db.schema.columnExists("users","email"),true);
  db.schema.renameColumn("users","email","address");
  db.schema.removeColumn("users","address");
  db.schema.renameTable("users","people");
  assert.equal(db.schema.tableExists("people"),true);
  assert.equal(db.schema.getColumns("people").length,3);
  db.schema.dropTable("people");
  assert.equal(db.schema.tableExists("people"),false);
}));
test("index, partial index, view and trigger",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.createIndex({name:"ix_active",table:"users",columns:["name"],where:trustedSql("active=1")});
  assert.equal(db.schema.getIndexes("users").length,1);
  db.schema.createView({name:"active_users",query:trustedSql("SELECT * FROM users WHERE active=1")});
  db.schema.createTrigger({name:"normalize_name",table:"users",timing:"AFTER",event:"INSERT",statements:[trustedSql("UPDATE users SET name=upper(new.name) WHERE id=new.id")]});
  db.execute("INSERT INTO users(name) VALUES (?)",["Brad"]);
  assert.equal(db.query("SELECT name FROM active_users")[0]?.name,"BRAD");
  db.schema.dropTrigger("normalize_name");
  db.schema.dropView("active_users");
  db.schema.dropIndex("ix_active");
  assert.equal(db.schema.getIndexes("users").length,0);
}));
test("constraint and foreign key enforcement",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.createTable({name:"posts",columns:{id:{type:"INTEGER",primaryKey:true},user:{type:"INTEGER",references:{table:"users",column:"id",onDelete:"CASCADE"}}}});
  assert.throws(()=>db.execute("INSERT INTO posts(user) VALUES (?)",[999]));
  assert.equal(db.schema.getForeignKeys("posts").length,1);
  db.schema.addConstraint(users,{kind:"unique",name:"uniq_name",columns:["name"]});
  db.execute("INSERT INTO users(name) VALUES (?)",["Brad"]);
  assert.throws(()=>db.execute("INSERT INTO users(name) VALUES (?)",["Brad"]));
  db.schema.removeConstraint({...users,constraints:[{kind:"unique",name:"uniq_name",columns:["name"]}]},"uniq_name");
  db.execute("INSERT INTO users(name) VALUES (?)",["Brad"]);
}));
test("explicit rebuild keeps data, owned index and autoincrement sequence",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.createIndex({name:"ix_name",table:"users",columns:["name"]});
  db.execute("INSERT INTO users(id,name) VALUES (?,?)",[10,"Brad"]);
  db.execute("INSERT INTO users(id,name) VALUES (?,?)",[100,"deleted"]);
  db.execute("DELETE FROM users WHERE id=100");
  db.schema.alterColumn(users,"active",{type:"TEXT",default:"yes"});
  assert.equal(db.query("SELECT active FROM users")[0]?.active,"1");
  assert.equal(db.schema.getIndexes("users").length,1);
  assert.equal(Number(db.execute("INSERT INTO users(name) VALUES (?)",["next"]).lastInsertRowid),101);
}));
test("rebuild protects data and rolls back failed constraints",()=>withDb(db=>{
  db.schema.createTable(users);
  db.execute("INSERT INTO users(name) VALUES (?)",["Brad"]);
  assert.throws(()=>db.schema.rebuildTable({name:"users",columns:{id:{type:"INTEGER",primaryKey:true},name:{type:"TEXT"}}}),/allowDataLoss/);
  assert.throws(()=>db.schema.rebuildTable({...users,columns:{...users.columns,email:{type:"TEXT",nullable:false}}}));
  assert.equal(db.schema.getColumns("users").length,3);
  assert.equal(db.query("SELECT name FROM users")[0]?.name,"Brad");
  assert.equal(db.query("PRAGMA foreign_keys")[0]?.foreign_keys,1);
}));
test("rebuild explicit mapping preserves renamed field",()=>withDb(db=>{
  db.schema.createTable(users);
  db.execute("INSERT INTO users(name) VALUES (?)",["Brad"]);
  db.schema.rebuildTable({name:"users",columns:{id:users.columns.id!,fullName:{type:"TEXT"},active:users.columns.active!}},{copy:{fullName:"name"}});
  assert.equal(db.query('SELECT "fullName" FROM users')[0]?.fullName,"Brad");
}));
test("rebuild refuses unreviewed views",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.createView({name:"v",query:trustedSql("SELECT name FROM users")});
  assert.throws(()=>db.schema.alterColumn(users,"name",{type:"TEXT"}),/blocked/);
}));
test("migration ledger applies once, refuses drift and rolls back failure",()=>withDb(db=>{
  const d=new SQLiteDialect();
  const m1={id:"001",up:[trustedSql(d.createTable(users))]};
  assert.deepEqual(db.migrate([m1]),["001"]);
  assert.deepEqual(db.migrate([m1]),[]);
  assert.throws(()=>db.migrate([{id:"001",up:[trustedSql("SELECT 1")]}]),/drift/);
  const m2={id:"002",up:[trustedSql(d.addColumn("users","email",{type:"TEXT"})),trustedSql("INVALID SQL")]};
  assert.throws(()=>db.migrate([m1,m2]));
  assert.equal(db.schema.columnExists("users","email"),false);
}));
test("nested transaction savepoints roll back independently",()=>withDb(db=>{
  db.schema.createTable(users);
  db.transaction(()=>{
    db.execute("INSERT INTO users(name) VALUES (?)",["outer"]);
    assert.throws(()=>db.transaction(()=>{
      db.execute("INSERT INTO users(name) VALUES (?)",["inner"]);
      throw new Error("fail");
    }));
  });
  assert.equal(db.query("SELECT count(*) as n FROM users")[0]?.n,1);
}));
test("strict, composite unique, generated columns and checks",()=>withDb(db=>{
  db.schema.createTable({name:"items",strict:true,columns:{
    id:{type:"INTEGER",primaryKey:true},a:{type:"INTEGER",check:trustedSql("a>0")},b:{type:"INTEGER"},
    total:{type:"INTEGER",generated:{expression:trustedSql("a+b"),storage:"STORED"}}
  },constraints:[{kind:"unique",columns:["a","b"]}]});
  db.execute("INSERT INTO items(a,b) VALUES (?,?)",[1,2]);
  assert.equal(db.query("SELECT total FROM items")[0]?.total,3);
  assert.throws(()=>db.execute("INSERT INTO items(a,b) VALUES (?,?)",[0,2]));
  assert.throws(()=>db.execute("INSERT INTO items(a,b) VALUES (?,?)",[1,2]));
}));
test("unsupported direct changes fail before SQL",()=>{
  const d=new SQLiteDialect();
  assert.throws(()=>d.addColumn("t","id",{type:"INTEGER",primaryKey:true}),/rebuild/);
  assert.throws(()=>d.addColumn("t","name",{type:"TEXT",nullable:false}),/default/);
  assert.throws(()=>d.createTable({name:"t",columns:{x:{type:"NUMERIC"}},strict:true}));
});
test("schema changes refuse a definition that would drop live constraints",()=>withDb(db=>{
  db.schema.createTable(users);
  const unique={kind:"unique" as const,name:"uq_name",columns:["name"]};
  const check={kind:"check" as const,name:"ck_name",expression:trustedSql("length(name) > 1")};
  db.schema.addConstraint(users,unique);
  db.schema.addConstraint({...users,constraints:[unique]},check);
  const change={type:"TEXT",nullable:false,default:"none"} as const;
  assert.throws(()=>db.schema.alterColumn(users,"name",change),/uq_name[\s\S]*ck_name/);
  assert.throws(()=>db.schema.addConstraint(users,{kind:"unique",columns:["active"]}),/does not match/);
  assert.throws(()=>db.schema.removeConstraint({...users,constraints:[check]},"ck_name"),/uq_name/);
  assert.equal(db.schema.getConstraints("users").unique.length,1);
  db.schema.alterColumn({...users,constraints:[unique,check]},"name",change);
  assert.equal(db.schema.getConstraints("users").unique.length,1);
  assert.throws(()=>db.execute("INSERT INTO users(name) VALUES ('x')"),/CHECK/);
  db.schema.alterColumn(users,"name",change,{allowSchemaDrift:true});
  assert.equal(db.schema.getConstraints("users").unique.length,0);
}));
test("drift check accepts equivalent SQL and incremental column changes",()=>withDb(db=>{
  db.exec(`create table People ( -- comment, with (punctuation)
    [id] integer not null primary key autoincrement, name text /* , */ NOT NULL, \`active\` INTEGER DEFAULT 1)`);
  db.schema.renameTable("People","users");
  const email={type:"TEXT",default:"a, (b) 'c'"} as const;
  const unique={kind:"unique" as const,columns:["name","active"]};
  db.schema.addConstraint(users,unique);
  db.schema.addColumn("users","mail",email);
  db.schema.renameColumn("users","mail","email");
  const current:TableDefinition={...users,columns:{...users.columns,email},constraints:[unique]};
  db.schema.alterColumn(current,"active",{type:"INTEGER",default:0});
  assert.equal(db.schema.getColumns("users").length,4);
  assert.equal(db.schema.getConstraints("users").unique.length,1);
}));
test("drift check covers collation, table options, generated columns and foreign keys",()=>withDb(db=>{
  const t:TableDefinition={name:"t",strict:true,withoutRowid:true,columns:{
    id:{type:"INTEGER",primaryKey:true},code:{type:"TEXT",collate:"NOCASE"},
    parent:{type:"INTEGER",references:{table:"t",column:"id",onDelete:"SET NULL"}},
    size:{type:"INTEGER",generated:{expression:trustedSql("length(code)")}}
  }};
  db.schema.createTable(t);
  const change={type:"TEXT",default:"x",collate:"NOCASE"} as const;
  for(const stale of [
    {...t,strict:false},{...t,withoutRowid:false},
    {...t,columns:{...t.columns,code:{type:"TEXT"}}},
    {...t,columns:{...t.columns,parent:{type:"INTEGER"}}},
    {...t,columns:{...t.columns,size:{type:"INTEGER",generated:{expression:trustedSql("1")}}}}
  ] as TableDefinition[]) assert.throws(()=>db.schema.alterColumn(stale,"code",change),/does not match/);
  db.schema.alterColumn(t,"code",change);
  db.schema.alterColumn({...t,columns:{...t.columns,code:change}},"code",{type:"TEXT"});
}));
test("async transaction callbacks are rejected before they run",async()=>{
  const db=new SQLiteDatabase(":memory:");
  try {
    db.schema.createTable(users);
    let ran=false;
    // @ts-expect-error async callbacks cannot be transactional
    assert.throws(()=>db.transaction(async()=>{ran=true;await null;db.execute("INSERT INTO users(name) VALUES ('leak')");}),/synchronous/);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ran,false);
    assert.equal(db.inTransaction,false);
    assert.equal(db.query("SELECT * FROM users").length,0);
  } finally { db.close(); }
});
test("rollback keeps the original error when SQLite already rolled back",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.createIndex({name:"uq",table:"users",columns:["name"],unique:true});
  db.execute("INSERT INTO users(name) VALUES ('a')");
  const clash=():void=>{db.execute("INSERT OR ROLLBACK INTO users(name) VALUES ('a')");};
  assert.throws(()=>db.transaction(clash),/UNIQUE/);
  assert.throws(()=>db.transaction(()=>db.transaction(clash)),/UNIQUE/);
  assert.equal(db.inTransaction,false);
  db.transaction(()=>db.execute("INSERT INTO users(name) VALUES ('b')"));
  assert.equal(db.query("SELECT * FROM users").length,2);
}));
test("statements are refused after SQLite cancels the transaction",()=>withDb(db=>{
  db.schema.createTable(users);
  db.schema.createIndex({name:"uq",table:"users",columns:["name"],unique:true});
  db.execute("INSERT INTO users(name) VALUES ('a')");
  const cancel=():void=>assert.throws(()=>db.execute("INSERT OR ROLLBACK INTO users(name) VALUES ('a')"),/UNIQUE/);
  const insert="INSERT INTO users(name) VALUES ('leak')";
  for(const write of [()=>db.execute(insert),()=>db.query(insert+" RETURNING id"),()=>db.exec(insert),()=>db.transaction(()=>db.exec(insert)),()=>{}])
    assert.throws(()=>db.transaction(()=>{cancel();write();}),/no longer active/);
  assert.throws(()=>db.transaction(()=>{assert.throws(()=>db.transaction(()=>{cancel();throw new Error("inner");}),/inner/);db.exec(insert);}),/no longer active/);
  assert.equal(db.query("SELECT * FROM users").length,1);
  db.transaction(()=>db.execute("INSERT INTO users(name) VALUES ('b')"));
  assert.equal(db.query("SELECT * FROM users").length,2);
}));
test("cached statements follow schema changes, rebind and survive eviction",()=>withDb(db=>{
  db.schema.createTable(users);
  db.execute("INSERT INTO users(name) VALUES (?)",["a"]);
  const all=()=>db.query("SELECT * FROM users");
  assert.deepEqual(Object.keys(all()[0]!),["id","name","active"]);
  db.schema.addColumn("users","note",{type:"TEXT"});
  assert.deepEqual(Object.keys(all()[0]!),["id","name","active","note"]);
  db.schema.rebuildTable(users,{allowDataLoss:true});
  assert.deepEqual(Object.keys(all()[0]!),["id","name","active"]);
  assert.equal(db.query("SELECT ? AS p",["x"])[0]?.p,"x");
  assert.equal(db.query("SELECT ? AS p")[0]?.p,null);
  for(let i=0;i<250;i++) assert.equal(db.query("SELECT "+i+" AS n")[0]?.n,i);
  assert.equal(all().length,1);
}));
