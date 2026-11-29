import { AsyncLocalStorage } from 'node:async_hooks'

import {
  Kysely,
  MysqlDialect,
  PostgresDialect,
  type Transaction
} from 'kysely'
import { createPool, type PoolOptions } from 'mysql2'
import { Pool as PgPool, types as pgTypes, type PoolConfig as PgPoolConfig } from 'pg'

import type { DatabaseConnectionConfig, PostgresConnectionConfig } from './env.js'

/** A row of unknown columns — keeps the internal Kysely bridge typed without `any`. */
export type LooseRow = Record<string, unknown>
/** The loosely-typed database Kysely operates on internally. */
export type LooseDatabase = Record<string, LooseRow>
export type ActiveConnection = Kysely<LooseDatabase> | Transaction<LooseDatabase>
type MysqlDialectPool = ConstructorParameters<typeof MysqlDialect>[0]['pool']

// Request-scoped connection. Using AsyncLocalStorage keeps `Model.objects` ergonomic
// (no threading a `db` everywhere) while staying serverless-safe: the connection is
// scoped to one invocation and never leaks across requests in a warm container
// (DESIGN_PRINCIPLES.md P5). There is no module-level *mutable* connection.
const storage = new AsyncLocalStorage<ActiveConnection>()

/** Run `fn` with `db` as the active connection for everything inside it. */
export function withConnection<T>(
  db: Kysely<LooseDatabase>,
  fn: () => Promise<T>
): Promise<T> {
  return storage.run(db, fn)
}

/** Get the active connection, or throw if execution isn't inside `withConnection`. */
export function getConnection(): ActiveConnection {
  const db = storage.getStore()
  if (db === undefined) {
    throw new Error(
      'No Tango database connection in scope. Wrap execution in withConnection(db, () => ...).'
    )
  }
  return db
}

/** The active connection if one is in scope, without throwing. */
export function currentConnection(): ActiveConnection | undefined {
  return storage.getStore()
}

function canStartTransaction(
  db: ActiveConnection
): db is Kysely<LooseDatabase> {
  return 'transaction' in db
}

export async function atomic<T>(fn: () => Promise<T>): Promise<T> {
  const db = getConnection()
  if (!canStartTransaction(db)) {
    return fn()
  }
  return db.transaction().execute((trx) => storage.run(trx, fn))
}

/** Build a real MySQL connection from mysql2 pool options. */
export function createMysqlConnection(
  options: PoolOptions
): Kysely<LooseDatabase> {
  const pool = createPool({
    // MySQL has no boolean type — `f.boolean()` migrates to tinyint(1), and
    // mysql2 returns tinyint as a number. Cast it back so rows match the
    // types the field builders declare (true/false, not 0/1).
    typeCast(field, next) {
      if (field.type === 'TINY' && field.length === 1) {
        const value = field.string()
        return value === null ? null : value !== '0'
      }
      // BIGINT (f.bigint(), COUNT(*)) is read as a JS number — exactly, or
      // not at all: mysql2 would otherwise round values past 2^53 silently.
      if (field.type === 'LONGLONG') {
        const value = field.string()
        return value === null ? null : parseInt8(value)
      }
      return next()
    },
    ...options
  }) as unknown as MysqlDialectPool
  return new Kysely<LooseDatabase>({
    dialect: new MysqlDialect({ pool })
  })
}

const PG_INT8_OID = 20

function parseInt8(value: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(
      `bigint value ${value} is outside the safe JavaScript integer range (±${Number.MAX_SAFE_INTEGER}).`
    )
  }
  return parsed
}

function tangoTypeParser(oid: number, format?: 'text' | 'binary'): unknown {
  if (oid === PG_INT8_OID && format !== 'binary') {
    return parseInt8
  }
  const parser: unknown =
    format === undefined ? pgTypes.getTypeParser(oid) : pgTypes.getTypeParser(oid, format)
  return parser
}

/**
 * Per-pool type parsers (never `pg.types.setTypeParser`, which mutates
 * process-global state). `int8` — what `COUNT(*)` returns — comes back as a
 * string by default; Tango's row types say `number`, so parse it, refusing
 * values a JS number cannot represent exactly.
 */
const PG_TYPES: NonNullable<PgPoolConfig['types']> = {
  getTypeParser: tangoTypeParser as typeof pgTypes.getTypeParser
}

/**
 * Build a real PostgreSQL connection backed by a `pg` pool.
 *
 * Every query is sent as an unnamed extended-protocol statement (Kysely never
 * names them), and nothing sets session state, so the connection works through
 * transaction-mode poolers such as PgBouncer (DESIGN_PRINCIPLES.md P5).
 */
export function createPostgresConnection(
  config: PostgresConnectionConfig
): Kysely<LooseDatabase> {
  const pool = new PgPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ...(config.ssl === undefined ? {} : { ssl: { rejectUnauthorized: config.ssl.rejectUnauthorized } }),
    ...(config.connectionLimit === undefined ? {} : { max: config.connectionLimit }),
    types: PG_TYPES
  })
  return new Kysely<LooseDatabase>({
    dialect: new PostgresDialect({ pool })
  })
}

/**
 * Build a connection for whichever dialect `config` names. This is what
 * `databaseFromEnv()` (server) and the CLI use, so a project switches databases
 * by changing its URL, not its code.
 */
export function createConnection(config: DatabaseConnectionConfig): Kysely<LooseDatabase> {
  if (config.dialect === 'postgres') {
    return createPostgresConnection(config)
  }
  return createMysqlConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ...(config.ssl === undefined ? {} : { ssl: config.ssl }),
    ...(config.connectionLimit === undefined ? {} : { connectionLimit: config.connectionLimit })
  })
}
