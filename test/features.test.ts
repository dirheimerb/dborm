import { test } from "node:test";
import assert from "node:assert/strict";
import { SQLiteDatabase, alias, and, asc, column, count, defineTable, eq, excluded, exists, gt, hasMany, inArray, inQuery, loadMany, max, planAdditiveSchema, raw, trustedSql, type Migration, type TableDefinition } from "../src/index.ts";

const people = defineTable("people", {
  id: column.integer({ primaryKey: true }),
  name: column.text({ nullable: false }),
  managerId: column.integer({ references: { table: "people", column: "id" } })
});
const events = defineTable("events", {
  id: column.bigint({ primaryKey: true }),
  personId: column.integer({ references: { table: "people", column: "id", onDelete: "CASCADE" } }),
  done: column.boolean({ nullable: false, default: false }),
  at: column.timestamp(),
  tags: column.json<string[]>()({ nullable: false, default: "[]" })
}, { strict: true });
const big = 9007199254740993n;
function withDb(work: (db: SQLiteDatabase) => void): void {
  const db = new SQLiteDatabase(":memory:");
  try { db.schema.createTable(people); db.schema.createTable(events); work(db); } finally { db.close(); }
}

test("column modes round-trip through insert, select, filter, update and aggregates", () => withDb(db => {
  const at = new Date("2026-01-02T03:04:05.678Z"), f = events.fields;
  const [row] = db.insert(events).values({ id: big, done: true, at, tags: ["a", "b"] }).returning();
  assert.deepEqual({ ...row }, { id: big, personId: null, done: true, at, tags: ["a", "b"] });
  db.insert(events).values({ id: 1n }).run();
  assert.deepEqual({ ...db.select(events).where(eq(f.id, 1n)).first() }, { id: 1n, personId: null, done: false, at: null, tags: [] });
  assert.equal(db.select(events).where(and(eq(f.done, true), eq(f.at, at), inArray(f.id, [big]))).all().length, 1);
  assert.deepEqual({ ...db.select(events).fields({ last: max(f.at), top: max(f.id), n: count() }).first() }, { last: at, top: big, n: 2 });
  assert.equal(db.update(events).set({ done: false, tags: [] }).where(eq(f.id, big)).returning({ done: f.done })[0]?.done, false);
  const upserted = db.insert(events).values({ id: 1n, tags: ["x"] }).onConflictDoUpdate(["id"], { tags: excluded(f.tags) }).returning();
  assert.deepEqual(upserted[0]?.tags, ["x"]);
  assert.throws(() => db.insert(events).values({ id: 5n, at: new Date(NaN) }).run(), /valid Date for at/);
  assert.throws(() => db.insert(events).values({ id: 5n, done: 1 as never }).run(), /boolean for done/);
}));
test("unsafe integers name the column, and raw queries can opt in to bigints", () => withDb(db => {
  assert.equal(db.execute("INSERT INTO people(id,name) VALUES (?,?)", [big, "x"]).lastInsertRowid, big);
  assert.equal(db.query("SELECT id FROM people", [], { bigints: true })[0]?.id, big);
  assert.throws(() => db.query("SELECT id FROM people"), RangeError);
  assert.throws(() => db.select(people).fields({ pid: people.fields.id, b: raw<bigint>(trustedSql("1"), [], "bigint") }).all(), /pid.*column\.bigint/);
  assert.equal(typeof db.execute("DELETE FROM people").changes, "number");
}));
test("first respects a smaller limit", () => withDb(db => {
  db.insert(people).values({ name: "a" }).run();
  assert.equal(db.select(people).limit(0).first(), undefined);
  assert.equal(db.select(people).limit(5).first()?.name, "a");
}));
test("loadMany matches keys like SQLite does", () => {
  const db = new SQLiteDatabase(":memory:");
  try {
    const a = defineTable("a", { k: column.text({ primaryKey: true }), n: column.bigint({ nullable: false }) });
    const b = defineTable("b", { k: column.text({ nullable: false, collate: "NOCASE" }), n: column.integer({ nullable: false }) });
    db.schema.createTable(a); db.schema.createTable(b);
    db.insert(a).values([{ k: "X", n: 1n }, { k: "x", n: 2n }, { k: "y", n: 3n }]).run();
    db.insert(b).values([{ k: "x", n: 1 }, { k: "X", n: 1 }]).run();
    const parents = db.select(a).orderBy(asc(a.fields.n)).all();
    assert.deepEqual(loadMany(db, hasMany(a, b, "k", "k"), parents).map(r => r.children.length), [2, 2, 0]);
    assert.deepEqual(loadMany(db, hasMany(a, b, "n", "n"), parents).map(r => r.children.length), [2, 0, 0]);
  } finally { db.close(); }
});
test("bulk inserts beyond the variable limit are split atomically", () => withDb(db => {
  // No foreign keys: deleting from people would scan the table once per row.
  const items = defineTable("items", { id: column.integer({ primaryKey: true }), name: column.text() });
  db.schema.createTable(items);
  const rows = Array.from({ length: 40_000 }, (_, i) => ({ id: i + 1, name: "n" + i }));
  assert.equal(db.insert(items).values(rows).run().changes, 40_000);
  db.delete(items).allowAll().run();
  assert.equal(db.insert(items).values(rows).returning({ id: items.fields.id }).at(-1)?.id, 40_000);
  db.delete(items).allowAll().run();
  assert.throws(() => db.insert(items).values([...rows, rows[0]!]).run(), /UNIQUE/);
  assert.equal(db.select(items).fields({ n: count() }).first()?.n, 0);
}));
test("aliases, exists and subqueries", () => withDb(db => {
  db.insert(people).values([{ id: 1, name: "boss", managerId: null }, { id: 2, name: "worker", managerId: 1 }]).run();
  const boss = alias(people, "boss"), p = people.fields;
  const rows = db.select(people).leftJoin(boss, eq(p.managerId, boss.fields.id)).fields({ name: p.name, boss: boss.fields.name }).orderBy(asc(p.id)).all();
  assert.deepEqual(rows.map(r => [r.name, r.boss]), [["boss", null], ["worker", "boss"]]);
  assert.equal(db.select(boss).where(eq(boss.fields.id, 1)).first()?.name, "boss");
  assert.throws(() => db.select(people).innerJoin(people, eq(p.id, p.id)), /alias/);
  const report = alias(people, "report");
  const managers = db.select(people).where(exists(db.select(report).where(eq(report.fields.managerId, p.id))));
  assert.deepEqual(managers.all().map(r => r.name), ["boss"]);
  const ids = db.select(report).fields({ id: report.fields.managerId }).where(gt(report.fields.id, 1));
  assert.deepEqual(db.select(people).where(and(eq(p.name, "boss"), inQuery(p.id, ids))).all().map(r => r.id), [1]);
}));
test("returning a projection from every mutation", () => withDb(db => {
  const p = people.fields;
  assert.deepEqual({ ...db.insert(people).values({ name: "a" }).returning({ key: p.id })[0] }, { key: 1 });
  assert.deepEqual({ ...db.update(people).set({ name: "b" }).where(eq(p.id, 1)).returning({ label: raw<string>(trustedSql("name || ?"), ["!"]) })[0] }, { label: "b!" });
  assert.deepEqual({ ...db.delete(people).where(eq(p.id, 1)).returning({ was: p.name })[0] }, { was: "b" });
}));
test("migrations can rebuild tables without cascading, atomically per rebuild", () => withDb(db => {
  const d = db.dialect;
  db.insert(people).values({ id: 1, name: "a" }).run();
  db.insert(events).values({ id: 1n, personId: 1 }).run();
  const strict: TableDefinition = { ...people, strict: true };
  const list: Migration[] = [
    { id: "1", up: [trustedSql("CREATE INDEX ix ON people(name)")] },
    { id: "2", up: [{ rebuild: strict, from: people }, trustedSql("UPDATE people SET name='z'")] },
    { id: "3", up: [trustedSql(d.addColumn("people", "extra", { type: "TEXT" }))] }
  ];
  assert.throws(() => db.transaction(() => db.migrate(list)), /outer transaction/);
  assert.deepEqual(db.migrate(list), ["1", "2", "3"]);
  assert.deepEqual(db.migrate(list), []);
  assert.deepEqual(db.transaction(() => db.migrate(list)), []);
  assert.equal(db.select(events).all().length, 1);
  assert.equal(db.schema.getIndexes("people").length, 1);
  assert.match(db.schema.getConstraints("people").definition!, /STRICT/);
  const bad: Migration = { id: "4", up: [trustedSql("DELETE FROM events"), { rebuild: people, from: people, options: { allowDataLoss: true } }] };
  assert.throws(() => db.migrate([...list, bad]), /does not match/);
  assert.equal(db.select(events).all().length, 1);
  assert.equal(db.query("PRAGMA foreign_keys")[0]?.foreign_keys, 1);
  assert.throws(() => db.migrate([list[0]!, { id: "2", up: [{ rebuild: people }] }, list[2]!]), /drift: 2/);
}));
test("planner is silent when in sync and reports real differences", () => withDb(db => {
  assert.deepEqual(planAdditiveSchema(db, [people, events]), { statements: [], warnings: [], blocked: [] });
  db.exec("CREATE TABLE manual (id INTEGER PRIMARY KEY, old TEXT, n TEXT UNIQUE)");
  const plan = planAdditiveSchema(db, [{ name: "manual", columns: { id: { type: "INTEGER", primaryKey: true }, n: { type: "TEXT" }, added: { type: "TEXT" } } }]);
  assert.equal(plan.statements.length, 1);
  assert.equal(plan.warnings.length, 3);
  assert.match(plan.warnings.join("\n"), /manual\.old: retained[\s\S]*only in database: "n" "text" "unique"/);
}));
