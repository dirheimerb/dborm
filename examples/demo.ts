import {SQLiteDatabase,defineTable,column,eq,count,asc,trustedSql,hasMany,loadMany} from "../src/index.ts";
const users=defineTable("users",{
  id:column.integer({primaryKey:true,autoIncrement:true}),
  email:column.text({nullable:false,unique:true}),
  name:column.text({nullable:false})
},{strict:true});
const posts=defineTable("posts",{
  id:column.integer({primaryKey:true,autoIncrement:true}),
  userId:column.integer({nullable:false,references:{table:"users",column:"id",onDelete:"CASCADE"}}),
  title:column.text({nullable:false})
},{strict:true});
// const db=new SQLiteDatabase(":memory:");
const db = new SQLiteDatabase("./app.db");
try{
  db.migrate([{id:"001_init",up:[users,posts].map(t=>trustedSql(db.dialect.createTable(t)))}]);
  const user=db.insert(users).values({name:"Brad",email:"brad@example.com"}).onConflictDoUpdate(["email"],{name:"Brad"}).returning()[0]!;
  db.insert(posts).values({userId:user.id,title:"First post"}).run();
  const query=db.select(users).leftJoin(posts,eq(users.fields.id,posts.fields.userId)).fields({name:users.fields.name,postCount:count(posts.fields.id)}).groupBy(users.fields.id).orderBy(asc(users.fields.name));
  console.log(query.toSQL());
  console.log(query.all());
  console.dir(`Users ${JSON.stringify(db.select(users).all())}`)
  console.log(loadMany(db,hasMany(users,posts,"id","userId"),db.select(users).all()));
}finally{db.close();}
