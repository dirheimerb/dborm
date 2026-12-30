import { select, InsertBuilder, MutationBuilder, type SelectBuilder } from "./query.ts";
import type { Columns, TableModel, TableSource } from "./model.ts";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import { types } from "node:util";
import { SQLiteDialect } from "./sqlite-dialect.ts";
import { schemaDrift } from "./schema-drift.ts";
import { identifier as id } from "./sql.ts";
import type { Binding, ColumnDefinition, Constraint, IndexDefinition, RebuildOptions, SqlExpression, TableDefinition, TriggerDefinition, ViewDefinition } from "./types.ts";

export type Row = Record<string, string | number | bigint | Uint8Array | null>;
export interface ColumnInfo extends Row {
  name: string; type: string; notnull: number; pk: number; hidden: number; dflt_value: string | null;
}
export interface SchemaObject extends Row { type: string; name: string; tbl_name: string; sql: string | null; }
/** Replace a table's schema inside a migration. When from is given, the live table must match it. */
export interface RebuildStep { readonly rebuild: TableDefinition; readonly from?: TableDefinition; readonly options?: RebuildOptions; }
export type MigrationStep = SqlExpression | RebuildStep;
export interface Migration { id: string; up: readonly MigrationStep[]; }
export interface QueryOptions { /** Read every integer as a bigint; needed for values above 2^53. */ bigints?: boolean }

/** Resolves to never for promises, so async transaction callbacks fail to compile. */
export type Synchronous<T> = T extends PromiseLike<unknown> ? never : T;

export interface DatabaseAdapter {
  query<T extends Row = Row>(sql: string, parameters?: readonly Binding[], options?: QueryOptions): T[];
  execute(sql: string, parameters?: readonly Binding[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  transaction<T>(work: () => Synchronous<T>): T;
  close(): void;
}

const MAX_CACHED_STATEMENTS = 100;
/** Longer SQL is mostly one-off bulk inserts, which are not worth keeping in memory. */
const MAX_CACHED_SQL_LENGTH = 10_000;

export class SQLiteDatabase implements DatabaseAdapter {
  readonly dialect = new SQLiteDialect();
  readonly schema: SchemaManager;
  private readonly connection: DatabaseSync;
  private depth = 0;
  /** Least recently used first. SQLite re-prepares cached statements itself after schema changes. */
  private readonly statements = new Map<string, StatementSync>();
  constructor(path: string, options: { wal?: boolean } = {}) {
    this.connection = new DatabaseSync(path);
    this.connection.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    if (options.wal !== false && path !== ":memory:") this.connection.exec("PRAGMA journal_mode=WAL;");
    this.schema = new SchemaManager(this);
  }
  query<T extends Row = Row>(sql: string, parameters: readonly Binding[] = [], options: QueryOptions = {}): T[] {
    // A caller-provided generic describes the expected row shape; not runtime validation.
    return this.prepare(sql, options.bigints).all(...parameters) as T[];
  }
  execute(sql: string, parameters: readonly Binding[] = []): { changes: number | bigint; lastInsertRowid: number | bigint } {
    // Read as bigints: Node otherwise throws for a rowid above 2^53 after the write has already happened.
    const { changes, lastInsertRowid } = this.prepare(sql, true).run(...parameters);
    const rowid = Number(lastInsertRowid);
    return { changes: Number(changes), lastInsertRowid: Number.isSafeInteger(rowid) ? rowid : lastInsertRowid };
  }
  /** Trusted developer SQL only. Never pass request input here. */
  exec(sql: string): void { this.assertTransactionActive(); this.connection.exec(sql); }
  private prepare(sql: string, bigints = false): StatementSync {
    this.assertTransactionActive();
    const statement = this.statements.get(sql) ?? this.connection.prepare(sql);
    statement.setReadBigInts(bigints);
    if (sql.length > MAX_CACHED_SQL_LENGTH) return statement;
    this.statements.delete(sql);
    this.statements.set(sql, statement);
    if (this.statements.size > MAX_CACHED_STATEMENTS) this.statements.delete(this.statements.keys().next().value!);
    return statement;
  }
  /** Once SQLite cancels a transaction, further statements in its callback would commit on their own. */
  private assertTransactionActive(): void {
    if (this.depth > 0 && !this.connection.isTransaction)
      throw new Error("Transaction is no longer active: it was rolled back by SQLite or ended manually");
  }
  get inTransaction(): boolean { return this.depth > 0; }
  transaction<T>(work: () => Synchronous<T>): T {
    // Reject before calling: code after an await would run outside the transaction and commit.
    if (types.isAsyncFunction(work)) throw new Error("Use a synchronous callback with SQLite transactions");
    const savepoint = id("orm_" + this.depth);
    const nested = this.depth > 0;
    this.exec(nested ? "SAVEPOINT " + savepoint : "BEGIN IMMEDIATE;");
    this.depth++;
    try {
      const result = work();
      if (result && typeof (result as { then?: unknown }).then === "function")
        throw new Error("Use a synchronous callback with SQLite transactions");
      this.exec(nested ? "RELEASE " + savepoint : "COMMIT;");
      return result as T;
    } catch (error) {
      try {
        // SQLite may already have rolled back, e.g. for ON CONFLICT ROLLBACK or a full disk.
        if (this.connection.isTransaction)
          this.exec(nested ? "ROLLBACK TO " + savepoint + "; RELEASE " + savepoint : "ROLLBACK;");
      } catch { /* The original error is the useful one. */ }
      throw error;
    } finally { this.depth--; }
  }
  select<C extends Columns, N extends string>(table: TableSource<C, N>): SelectBuilder<TableSource<C, N>["fields"]> { return select(this,table); }
  insert<C extends Columns>(table: TableModel<C>): InsertBuilder<C> { return new InsertBuilder(this,table); }
  update<C extends Columns>(table: TableModel<C>): MutationBuilder<C> { return new MutationBuilder(this,table,"UPDATE"); }
  delete<C extends Columns>(table: TableModel<C>): MutationBuilder<C> { return new MutationBuilder(this,table,"DELETE"); }
  foreignKeyCheck(): Row[] { return this.query("PRAGMA foreign_key_check;"); }
  integrityCheck(): Row[] { return this.query("PRAGMA integrity_check;"); }
  close(): void { this.statements.clear(); this.connection.close(); }
  /**
   * Apply ordered, immutable, forward-only migrations. Consecutive SQL-only migrations run in one atomic batch.
   * A migration with a rebuild step runs in its own transaction with foreign key actions off, so if a later
   * migration fails, earlier batches stay applied and the next call resumes after them.
   */
  migrate(migrations: readonly Migration[]): string[] {
    if (new Set(migrations.map(m=>m.id)).size !== migrations.length || migrations.some(m=>!m.id.trim()))
      throw new Error("Invalid or duplicate migration id");
    const checksums = migrations.map(m=>createHash("sha256").update(JSON.stringify(m.up.map(s=>this.stepContent(s)))).digest("hex"));
    const appliedCount = (): number => {
      const applied = this.query<{id:string;checksum:string}>('SELECT id, checksum FROM "__orm_migrations" ORDER BY rowid;');
      for (const [i,entry] of applied.entries()) {
        if (migrations[i]?.id!==entry.id || checksums[i]!==entry.checksum) throw new Error("Migration history drift: " + entry.id);
      }
      return applied.length;
    };
    const hasRebuild = (m: Migration): boolean => m.up.some(s=>"rebuild" in s);
    const done: string[] = [];
    let next = 0;
    do {
      const isolated = next<migrations.length && hasRebuild(migrations[next]!);
      let end = next+1;
      if (!isolated) while (end<migrations.length && !hasRebuild(migrations[end]!)) end++;
      const batch = (): string[] => this.transaction(()=>{
        this.exec('CREATE TABLE IF NOT EXISTS "__orm_migrations" (id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);');
        const ids: string[] = [];
        for (let i=appliedCount();i<Math.min(end,migrations.length);i++) {
          const m=migrations[i]!;
          for (const step of m.up) {
            if ("rebuild" in step) this.schema.applyRebuild(step.rebuild,step.options,step.from);
            else this.exec(step.sql);
          }
          this.execute('INSERT INTO "__orm_migrations" (id, checksum) VALUES (?, ?)',[m.id,checksums[i]!]);
          ids.push(m.id);
        }
        if(this.foreignKeyCheck().length) throw new Error("Migration violates foreign keys");
        return ids;
      });
      const pending = isolated && !(this.schema.tableExists("__orm_migrations") && appliedCount()>next);
      done.push(...(pending ? this.schema.withoutForeignKeys(batch) : batch()));
      next = end;
    } while (next<migrations.length);
    return done;
  }
  /** Checksum input. SQL steps stay plain strings so existing ledgers remain valid. */
  private stepContent(step: MigrationStep): unknown {
    if (!("rebuild" in step)) return step.sql;
    const { copy, allowDataLoss, allowSchemaDrift, recreate } = step.options ?? {};
    return { rebuild: this.dialect.createTable(step.rebuild), from: step.from && this.dialect.createTable(step.from), copy, allowDataLoss, allowSchemaDrift, recreate };
  }
}

export class SchemaManager {
  private readonly db: SQLiteDatabase;
  constructor(db: SQLiteDatabase) { this.db=db; }
  private get d(): SQLiteDialect { return this.db.dialect; }
  listObjects(): SchemaObject[] { return this.db.query<SchemaObject>("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE substr(name, 1, 7) <> 'sqlite_' ORDER BY type,name"); }
  getTables(): SchemaObject[] { return this.listObjects().filter(o=>o.type==="table"); }
  getViews(): SchemaObject[] { return this.listObjects().filter(o=>o.type==="view"); }
  getTriggers(table?: string): SchemaObject[] { return this.listObjects().filter(o=>o.type==="trigger" && (table===undefined || o.tbl_name===table)); }
  getColumns(table: string): ColumnInfo[] { return this.db.query<ColumnInfo>("SELECT * FROM pragma_table_xinfo(?)",[table]); }
  getIndexes(table: string): Row[] { return this.db.query("SELECT * FROM pragma_index_list(?)",[table]); }
  getIndexColumns(index: string): Row[] { return this.db.query("SELECT * FROM pragma_index_xinfo(?)",[index]); }
  getForeignKeys(table: string): Row[] { return this.db.query("SELECT * FROM pragma_foreign_key_list(?)",[table]); }
  /** SQLite does not expose CHECK/named constraints as structured rows. Original SQL is returned. */
  getConstraints(table: string): { primaryKey: ColumnInfo[]; unique: Row[]; foreignKeys: Row[]; definition: string | null } {
    return {
      primaryKey: this.getColumns(table).filter(c=>c.pk>0).sort((a,b)=>a.pk-b.pk),
      unique: this.getIndexes(table).filter(i=>i.origin==="u"),
      foreignKeys:this.getForeignKeys(table),
      definition:this.getTables().find(o=>o.name===table)?.sql??null
    };
  }
  tableExists(table: string): boolean { return this.getTables().some(t=>t.name.toLowerCase()===table.toLowerCase()); }
  columnExists(table: string,column: string): boolean { return this.getColumns(table).some(c=>c.name.toLowerCase()===column.toLowerCase()); }
  createTable(t: TableDefinition, ifNotExists=false): void { this.db.exec(this.d.createTable(t,ifNotExists)); }
  dropTable(table: string): void { this.db.exec(this.d.dropTable(table)); }
  renameTable(table:string,name:string): void { this.db.exec(this.d.renameTable(table,name)); }
  addColumn(table:string,column:string,c:ColumnDefinition): void { this.db.exec(this.d.addColumn(table,column,c)); }
  removeColumn(table:string,column:string): void { this.db.exec(this.d.removeColumn(table,column)); }
  renameColumn(table:string,column:string,name:string): void { this.db.exec(this.d.renameColumn(table,column,name)); }
  createIndex(i:IndexDefinition): void { this.db.exec(this.d.createIndex(i)); }
  dropIndex(name:string): void { this.db.exec(this.d.dropIndex(name)); }
  createView(v:ViewDefinition): void { this.db.exec(this.d.createView(v)); }
  dropView(name:string): void { this.db.exec(this.d.dropView(name)); }
  createTrigger(t:TriggerDefinition): void { this.db.exec(this.d.createTrigger(t)); }
  dropTrigger(name:string): void { this.db.exec(this.d.dropTrigger(name)); }
  alterColumn(current:TableDefinition,column:string,definition:ColumnDefinition,options:RebuildOptions={}): void {
    if(!Object.hasOwn(current.columns,column)) throw new Error("Unknown column");
    this.rebuild({...current,columns:{...current.columns,[column]:definition}},options,current);
  }
  addConstraint(current:TableDefinition,constraint:Constraint,options:RebuildOptions={}): void {
    this.rebuild({...current,constraints:[...(current.constraints??[]),constraint]},options,current);
  }
  removeConstraint(current:TableDefinition,name:string,options:RebuildOptions={}): void {
    if(!(current.constraints??[]).some(c=>c.name===name)) throw new Error("Unknown named table constraint");
    this.rebuild({...current,constraints:(current.constraints??[]).filter(c=>c.name!==name)},options,current);
  }
  /** Explicit replacement schema; preserves mapped data and either restores owned objects or fails atomically. */
  rebuildTable(target:TableDefinition,options:RebuildOptions={}): void { this.rebuild(target,options); }
  /** When current is given, the live table must match it so nothing undeclared is silently dropped. */
  private rebuild(target:TableDefinition,options:RebuildOptions,current?:TableDefinition): void {
    this.withoutForeignKeys(()=>this.db.transaction(()=>this.applyRebuild(target,options,current)));
  }
  /** @internal SQLite ignores changes to this pragma inside a transaction. */
  withoutForeignKeys<T>(work:()=>T): T {
    if(this.db.inTransaction) throw new Error("Rebuild needs its own outer transaction");
    const fk = this.db.query("PRAGMA foreign_keys")[0]?.foreign_keys===1;
    this.db.exec("PRAGMA foreign_keys=OFF;");
    try { return work(); }
    finally { if(fk) this.db.exec("PRAGMA foreign_keys=ON;"); }
  }
  /** @internal Must run in a transaction with foreign keys off, or dropping the old table would cascade. */
  applyRebuild(target:TableDefinition,options:RebuildOptions={},current?:TableDefinition): void {
    if(!this.db.inTransaction || this.db.query("PRAGMA foreign_keys")[0]?.foreign_keys!==0) throw new Error("Rebuild needs a transaction with foreign keys off");
    const old=this.getTables().find(t=>t.name===target.name);
    if(!old || !old.sql || /^CREATE\s+VIRTUAL/i.test(old.sql)) throw new Error("Expected existing ordinary table");
    // Conservative until dependency analysis is implemented. No unreviewed view/trigger changes.
    if(this.getViews().length || this.getTriggers().some(t=>t.tbl_name!==target.name))
      throw new Error("Rebuild blocked by views or external triggers; handle dependencies explicitly");
    if(current && !options.allowSchemaDrift) {
      const drift=schemaDrift(old.sql,this.d.createTable(current));
      if(drift.length) throw new Error("Definition of "+target.name+" does not match the database; update it or set allowSchemaDrift:\n  "+drift.join("\n  "));
    }
    const oldCols=this.getColumns(target.name);
    const sourceNames=new Set(oldCols.map(c=>c.name));
    const owned=this.listObjects().filter(o=>o.tbl_name===target.name && (o.type==="index"||o.type==="trigger") && o.sql!==null);
    const temp="__orm_rebuild_"+randomUUID().replaceAll("-","");
    this.db.exec(this.d.createTable({...target,name:temp}));
    const pairs: [string,string][]=[];
    const used=new Set<string>();
    for(const [name,c] of Object.entries(target.columns)) {
      if(c.generated) continue;
      const source=options.copy?.[name] ?? (sourceNames.has(name)?name:undefined);
      if(typeof source==="string") {
        if(!sourceNames.has(source)) throw new Error("Unknown copy source: "+source);
        pairs.push([name,id(source)]); used.add(source);
      } else if(source) pairs.push([name,source.sql]);
    }
    for(const name of Object.keys(options.copy??{})) if(!Object.hasOwn(target.columns,name)||target.columns[name]?.generated) throw new Error("Invalid copy target: "+name);
    if(!options.allowDataLoss && oldCols.some(c=>c.hidden===0&&!used.has(c.name))) throw new Error("Explicit allowDataLoss required for unmapped columns");
    const count=this.db.query("SELECT count(*) AS n FROM "+id(target.name))[0]?.n;
    if(!pairs.length && count!==0) throw new Error("Cannot preserve rows without a copy mapping");
    if(pairs.length) this.db.exec("INSERT INTO "+id(temp)+" ("+pairs.map(p=>id(p[0])).join(", ")+") SELECT "+pairs.map(p=>p[1]).join(", ")+" FROM "+id(target.name)+";");
    if(this.db.query("SELECT count(*) AS n FROM "+id(temp))[0]?.n!==count) throw new Error("Row count changed");
    const hasSequence=this.db.query("SELECT name FROM sqlite_schema WHERE name='sqlite_sequence'").length>0;
    const sequence=hasSequence?this.db.query("SELECT seq FROM sqlite_sequence WHERE name=?",[target.name])[0]?.seq:undefined;
    this.db.exec(this.d.dropTable(target.name));
    this.db.exec(this.d.renameTable(temp,target.name));
    if((typeof sequence==="number"||typeof sequence==="bigint") && Object.values(target.columns).some(c=>c.autoIncrement)) {
      const updated=this.db.execute("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name=?",[sequence,target.name]);
      if(updated.changes===0) this.db.execute("INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)",[target.name,sequence]);
    }
    for(const sql of options.recreate??owned.map(o=>({sql:o.sql!}))) this.db.exec(sql.sql);
    if(this.db.foreignKeyCheck().length) throw new Error("Rebuild violates foreign keys");
  }
}
