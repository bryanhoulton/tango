---
'@tango-ts/orm': minor
'@tango-ts/migrations': minor
'@tango-ts/server': minor
'@tango-ts/cli': minor
---

PostgreSQL support alongside MySQL.

- **Connection:**
  - `databaseConfigFromEnv()`, `createConnection()` and `createPostgresConnection()` (backed by `pg`) in `@tango-ts/orm`.
  - `databaseFromEnv()` in `@tango-ts/server`.
  - The dialect comes from the `TANGO_DATABASE_URL` / `DATABASE_URL` scheme (`mysql://`, `postgres://`, `postgresql://`), `TANGO_DB_DIALECT`, or an explicit `dialect` option.
  - `mysqlFromEnv()` / `mysqlConfigFromEnv()` are unchanged.
  - Generated projects now use `databaseFromEnv()`.
- **ORM:**
  - Lookups are dialect-correct (`ILIKE` on Postgres; plain `LIKE` for the case-sensitive lookups).
  - `create()` uses `RETURNING`.
  - `autoNow` columns are refreshed on update.
  - `int8` is parsed to a safe JS number.
  - `QuerySet.compile(dialect?)` and `dialectOf(db)` are new.
  - Queries work through PgBouncer in transaction mode.
- **Migrations:**
  - `renderOperation(s)(ops, dialect?)` render Postgres DDL: identity columns, `timestamptz`, native `boolean` and `double precision`.
  - `introspectSchema` reads Postgres.
  - The executor runs each Postgres migration in a transaction (`Migration.atomic: false` opts out).
  - Snapshots stay dialect-neutral, so existing migration files apply to either database.
- **CLI:**
  - `tango migrate` and `createsuperuser` work on Postgres.
  - `ensureDatabase()` and `databaseConnectionOptionsFromEnv()` are new.

MySQL output is unchanged.
