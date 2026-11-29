# @tango-ts/migrations

## Responsibility

Schema **state**, the **autodetector**, the **MySQL and PostgreSQL renderers**, and the **executor**.
Turns model definitions into a normalized `SchemaSnapshot`, diffs two snapshots
(expected -> target) into reversible `Operation`s, renders those to MySQL or PostgreSQL DDL, and
applies/rolls them back against a real database with a `tango_migrations` ledger.
`introspectSchema` reads the live DB back into a snapshot for round-trip verification
and drift detection. Detection is **pure and DB-free** (CI/serverless friendly);
application runs at **deploy time**, never per request.

## What it responds to

- An array of models (`Model[]`) -> `buildSnapshot` -> `SchemaSnapshot`.
- Two snapshots (from a prior migration vs current models) -> `diffSnapshots` -> `Operation[]`.

## Functionality

- `buildSnapshot(models)` / `buildTableSnapshot(model)` / `emptySnapshot()`.
- `buildTableSnapshot` includes `uniqueTogether` groups in `uniques` (deduplicated
  against column-level `unique()`), and resolves foreign-key column types from the
  referenced column. Column types include `bigint`, `json` (Postgres `jsonb`), and
  `uuid` (MySQL `char(36)`), with `defaultRandom` and JSON defaults rendered as
  expression defaults.
- `Operation` IR: `createTable`, `dropTable`, `renameTable`, `addColumn`, `dropColumn`,
  `alterColumn`, `renameColumn`, `addUnique`, `dropUnique`, `runSql` (escape hatch).
- `diffSnapshots(from, to, { renames })` — deterministic, ordered autodetector.
- `detectRenameCandidates(from, to)` — ambiguous drop+add pairs for the CLI to prompt on.
- `renderOperation(op, dialect?)` / `renderOperations(ops, dialect?)` — `Operation`
  -> forward + reverse DDL. MySQL by default (existing output is byte-identical);
  `'postgres'` renders identity columns, `timestamptz`, native `boolean`,
  `double precision`, double-quoted identifiers, and per-attribute `ALTER COLUMN`.
- `introspectSchema(db)` — live DB -> `SchemaSnapshot`: MySQL via `information_schema`,
  Postgres via `information_schema` + `pg_catalog` (constraints).
- `planMigration`, `migrate`, `rollback`, `appliedMigrations`, `ensureMigrationsTable`.
  The executor detects the dialect from the connection. On Postgres each migration
  (its DDL plus its ledger row) runs in one transaction; `Migration.atomic: false`
  opts out (Django's `Migration.atomic`).

## Design patterns that matter here

- **Single source of truth (P2):** snapshots are derived from the same `FieldSpec`
  that drives the ORM. No separate schema declaration.
- **Pure / DB-free:** detection never touches a database (CI + serverless friendly).
- **Dialect-neutral snapshots:** a snapshot records logical column types (`int`,
  `datetime`, ...), never dialect types. Rendering happens at apply time, so the
  same migration files apply to MySQL and PostgreSQL, and existing MySQL projects'
  snapshots and migrations are unchanged.
- **Snapshot-diff, not replay:** the "from" state is a stored snapshot, not a replay of
  historical operations — simpler and deterministic.
- **No destructive guessing:** renames are supplied explicitly (interactive prompt or
  `renamedFrom()` hints). `detectRenameCandidates` surfaces ambiguity; it never resolves
  it silently.

## Public contract

Everything re-exported from `src/index.ts`.

## Testing

- Unit (`test/diff.test.ts`, `test/snapshot.test.ts`): exact `Operation[]` assertions
  for create/drop/add/alter/rename/unique scenarios.
- Unit (`test/mysql.test.ts`): exact forward/reverse DDL per operation.
- Parity (`test/django-parity.test.ts`): the same scenarios are fed to a real Django
  `MigrationAutodetector` (via `uv run` + Django) and compared. Fails loudly if uv or
  Django is unavailable — it never skips.
- Integration (`test/executor.integration.test.ts`): the round-trip keystone — apply to
  each real database (MySQL, PostgreSQL, PostgreSQL via PgBouncer), `introspectSchema`,
  and assert the live schema equals the target snapshot; plus idempotency and rollback.
- Unit (`test/postgres.test.ts`): exact forward/reverse PostgreSQL DDL per operation.
