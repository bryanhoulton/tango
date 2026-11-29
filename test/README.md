# test/

## Responsibility

Shared infrastructure for the integration suites. `database.ts` gives every
`*.integration.test.ts` its connection and its tables, so one suite runs
unchanged against every supported database. This folder contains no tests.

## What it responds to

`TANGO_TEST_DATABASE_URL`, which `vitest.integration.config.ts` sets once per
database project:

| Project | Default URL |
| --- | --- |
| `mysql` | `mysql://root:tango@127.0.0.1:3307/tango_test` |
| `postgres` | `postgres://postgres:tango@127.0.0.1:5433/tango_test` |
| `pgbouncer` | `postgres://postgres:tango@127.0.0.1:6433/tango_test` (PgBouncer, transaction mode) |

Override the defaults with `TANGO_TEST_MYSQL_URL`, `TANGO_TEST_POSTGRES_URL`, or
`TANGO_TEST_PGBOUNCER_URL`. `yarn db:up` starts all three from `docker-compose.yml`.

## Functionality

- `testDatabaseUrl()`, `testDatabaseConfig()`, and `testDialect()` describe
  the current project's database.
- `createTestConnection()` returns a real connection. Destroy it in `afterAll`.
- `createTables(db, dialect, models)` drops leftovers, then creates the models'
  tables with the migrations renderer for the dialect (the same DDL `tango migrate`
  runs).
- `dropTables(db, names)` drops tables if they exist (`cascade`).

## Design patterns that matter here

- **Parameterized, never forked** (DESIGN_PRINCIPLES.md §4.5): a suite asks
  for "the database", never for MySQL or Postgres. Dialect branches in a test
  are reserved for asserting a documented dialect difference.
- **Never skip:** a missing URL or an unreachable database throws.
- **Production DDL:** tables come from the migrations renderer, not hand-written SQL.

## Public contract

Test-only. Nothing in `packages/*/src` may import from here.

## Testing

Exercised by every `packages/*/test/*.integration.test.ts`. Run them with
`yarn test:integration`, or `yarn test:integration --project postgres` for a
single database.
