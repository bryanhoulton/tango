// Shared integration-test database access. Every *.integration.test.ts gets its
// connection and its tables from here, so one suite runs unchanged against each
// supported database: vitest.integration.config.ts defines one project per
// database and sets TANGO_TEST_DATABASE_URL for it (DESIGN_PRINCIPLES.md §4.5 —
// parameterized, never forked). Nothing here skips: a missing database fails.
import {
  buildSnapshot,
  diffSnapshots,
  emptySnapshot,
  renderOperations,
  type SnapshotModel
} from '@tango-ts/migrations'
import {
  createConnection,
  databaseConfigFromEnv,
  type DatabaseConnectionConfig,
  type DatabaseDialect,
  type LooseDatabase
} from '@tango-ts/orm'
import { sql, type Kysely } from 'kysely'

/** The URL of the database this test project runs against. */
export function testDatabaseUrl(): string {
  const url = process.env.TANGO_TEST_DATABASE_URL
  if (url === undefined || url.length === 0) {
    throw new Error(
      'TANGO_TEST_DATABASE_URL is not set. Run integration tests with `yarn test:integration` ' +
        '(vitest.integration.config.ts sets it per database project).'
    )
  }
  return url
}

/** The resolved connection settings for this test project's database. */
export function testDatabaseConfig(): DatabaseConnectionConfig {
  return databaseConfigFromEnv({}, { TANGO_DATABASE_URL: testDatabaseUrl() })
}

export function testDialect(): DatabaseDialect {
  return testDatabaseConfig().dialect
}

/** A fresh connection to this test project's database. Destroy it in afterAll. */
export function createTestConnection(): Kysely<LooseDatabase> {
  return createConnection(testDatabaseConfig())
}

/**
 * Drop tables if they exist. `cascade` lets Postgres drop a table other tables
 * still reference; MySQL accepts and ignores the keyword.
 */
export async function dropTables(
  db: Kysely<LooseDatabase>,
  tableNames: readonly string[]
): Promise<void> {
  for (const name of tableNames) {
    await sql`drop table if exists ${sql.table(name)} cascade`.execute(db)
  }
}

/**
 * (Re)create the tables for `models` exactly as `tango migrate` would — the
 * migrations renderer for this database's dialect — after dropping any
 * leftovers. Tests therefore exercise production DDL, not a hand-written copy.
 */
export async function createTables(
  db: Kysely<LooseDatabase>,
  dialect: DatabaseDialect,
  models: readonly SnapshotModel[]
): Promise<void> {
  const snapshot = buildSnapshot(models)
  await dropTables(db, Object.keys(snapshot.tables).reverse())
  const { up } = renderOperations(diffSnapshots(emptySnapshot(), snapshot), dialect)
  for (const statement of up) {
    await sql.raw(statement).execute(db)
  }
}
