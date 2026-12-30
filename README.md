# dborm

A type-safe TypeScript ORM and schema compiler for SQLite, built on `node:sqlite` with no runtime dependencies. Requires Node 24 or later.

```ts
import { SQLiteDatabase, defineTable, column, eq, trustedSql } from "dborm";

const users = defineTable("users", {
  id: column.integer({ primaryKey: true }),
  email: column.text({ nullable: false, unique: true }),
  active: column.boolean({ nullable: false, default: true }),
  tags: column.json<string[]>()({ nullable: false, default: "[]" })
});

const db = new SQLiteDatabase("app.db");
db.migrate([{ id: "001_users", up: [trustedSql(db.dialect.createTable(users))] }]);

db.insert(users).values({ email: "a@example.com", tags: ["admin"] }).run();
const user = db.select(users).where(eq(users.fields.email, "a@example.com")).first();
```

## Columns

`text`, `integer`, `real`, `blob`, `numeric` and `any` map directly to SQLite types. These add a conversion:

| Helper | TypeScript | Stored as |
| --- | --- | --- |
| `boolean` | `boolean` | INTEGER 0 or 1 |
| `bigint` | `bigint` | INTEGER, full 64-bit |
| `timestamp` | `Date` | INTEGER, Unix milliseconds |
| `json<T>()` | `T` | TEXT |

Columns are nullable unless you set `nullable: false` or `primaryKey: true`. An `integer` value above 2^53 throws when read; use `bigint` for those.

## Queries

- **Joins:** without `.fields({...})` only the base table's columns are returned. Columns of a left-joined table are typed as nullable.
- **Self-joins:** use `alias(users, "manager")`.
- **Subqueries:** use `exists(query)` and `inQuery(column, query)`.
- **Updates and deletes** need a `where()` or an explicit `allowAll()`.
- **Large inserts** are split into batches inside one transaction.
- **Values** are always bound. `trustedSql()` and `raw()` are escape hatches: never pass user input to them.

`db.transaction()` callbacks must be synchronous. Nested calls use savepoints.

## Migrations

Migrations are ordered, forward-only and checksummed, so never edit one that has been applied. Steps are SQL or table rebuilds, for changes that `ALTER TABLE` cannot make:

```ts
{ id: "002_strict", up: [{ rebuild: newUsers, from: oldUsers }] }
```

With `from`, the rebuild is refused if the live table differs from that definition. Without it, anything missing from the new definition is dropped, although dropping a column always needs `allowDataLoss`.

Consecutive SQL-only migrations run in one transaction. A migration with a rebuild runs in its own, with foreign key actions such as `CASCADE` off. If a later migration fails, earlier batches stay applied.

`planAdditiveSchema(db, tables)` proposes new tables and columns, and warns about other differences. It does not compare indexes, triggers or views.

## Development

`pnpm check` runs the typecheck, tests and build.
