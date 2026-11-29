import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DialectAdapter
} from 'kysely'

import type { ActiveConnection, LooseDatabase } from './connection.js'

/**
 * The SQL dialects Tango supports. A project picks one from its connection
 * URL (`mysql://` / `postgres://`); everything above the connection — models,
 * lookups, migrations — is written once and rendered per dialect.
 */
export type DatabaseDialect = 'mysql' | 'postgres'

/** Every supported dialect, in a stable order (used by tests and the CLI). */
export const DATABASE_DIALECTS: readonly DatabaseDialect[] = ['mysql', 'postgres']

function adapterName(adapter: DialectAdapter): string {
  const proto: unknown = Object.getPrototypeOf(adapter)
  if (typeof proto === 'object' && proto !== null && 'constructor' in proto) {
    const ctor = proto.constructor
    if (typeof ctor === 'function') {
      return ctor.name
    }
  }
  return ''
}

/**
 * The dialect a Kysely connection speaks, read from its adapter — no extra
 * bookkeeping, so any Kysely built on the MySQL or Postgres adapter (including
 * third-party drivers such as PlanetScale's or Neon's) is recognized.
 */
export function dialectOf(db: ActiveConnection | Kysely<LooseDatabase>): DatabaseDialect {
  const adapter = db.getExecutor().adapter
  // `instanceof` misses adapters from a second copy of kysely in node_modules,
  // so fall back to the class name.
  if (adapter instanceof PostgresAdapter || adapterName(adapter) === 'PostgresAdapter') {
    return 'postgres'
  }
  if (adapter instanceof MysqlAdapter || adapterName(adapter) === 'MysqlAdapter') {
    return 'mysql'
  }
  throw new Error(
    `Unsupported database adapter "${adapterName(adapter) || 'unknown'}". Tango supports MySQL and PostgreSQL Kysely dialects.`
  )
}

/**
 * A driverless Kysely used only to compile queries to SQL — no database required.
 * This powers the unit tests that assert generated SQL. It is pure, deterministic,
 * and immutable, so it is safe as a module constant (it holds no request state).
 */
export const COMPILE_ONLY: Kysely<LooseDatabase> = new Kysely<LooseDatabase>({
  dialect: {
    createAdapter: () => new MysqlAdapter(),
    createDriver: () => new DummyDriver(),
    createQueryCompiler: () => new MysqlQueryCompiler(),
    createIntrospector: (db) => new MysqlIntrospector(db)
  }
})

/** The PostgreSQL twin of `COMPILE_ONLY`: compiles to Postgres SQL with no database. */
export const COMPILE_ONLY_POSTGRES: Kysely<LooseDatabase> = new Kysely<LooseDatabase>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createQueryCompiler: () => new PostgresQueryCompiler(),
    createIntrospector: (db) => new PostgresIntrospector(db)
  }
})

/** The compile-only Kysely for a dialect. */
export function compileOnly(dialect: DatabaseDialect): Kysely<LooseDatabase> {
  return dialect === 'postgres' ? COMPILE_ONLY_POSTGRES : COMPILE_ONLY
}
