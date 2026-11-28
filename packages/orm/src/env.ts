/**
 * Environment-driven database connection configuration, shared by
 * `@tango-ts/server` (`databaseFromEnv` / `mysqlFromEnv`) and the `tango` CLI
 * so the resolution rules exist in exactly one place.
 *
 * Dialect: explicit `dialect` option > TANGO_DATABASE_URL / DATABASE_URL
 * scheme (`mysql://`, `postgres://`, `postgresql://`) > TANGO_DB_DIALECT >
 * `mysql`. An explicit dialect that contradicts the URL scheme is an error.
 *
 * Every other field: explicit option > URL > TANGO_DB_* variable >
 * development default. Development defaults match the framework's
 * docker-compose databases and are refused when `NODE_ENV=production` — a
 * production process must be configured explicitly.
 */

import type { DatabaseDialect } from './dialect.js'

export interface MysqlSslConfig {
  readonly rejectUnauthorized: boolean
}

/** TLS settings; identical for both dialects. */
export type DatabaseSslConfig = MysqlSslConfig

export interface MysqlConnectionConfig {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password: string
  readonly database: string
  readonly ssl?: MysqlSslConfig
  readonly connectionLimit?: number
}

/** Resolved PostgreSQL settings. `connectionLimit` becomes the `pg` pool's `max`. */
export type PostgresConnectionConfig = MysqlConnectionConfig

/** A resolved connection config, tagged with the dialect it is for. */
export type DatabaseConnectionConfig =
  | (MysqlConnectionConfig & { readonly dialect: 'mysql' })
  | (PostgresConnectionConfig & { readonly dialect: 'postgres' })

export interface MysqlEnvOptions {
  readonly projectName?: string
  readonly host?: string
  readonly port?: number
  readonly user?: string
  readonly password?: string
  readonly database?: string
  readonly ssl?: MysqlSslConfig | boolean
  readonly connectionLimit?: number
}

export interface DatabaseEnvOptions extends MysqlEnvOptions {
  /** Force a dialect instead of reading it from the URL scheme / TANGO_DB_DIALECT. */
  readonly dialect?: DatabaseDialect
}

interface UrlParts {
  readonly dialect: DatabaseDialect
  readonly host?: string
  readonly port?: number
  readonly user?: string
  readonly password?: string
  readonly database?: string
  readonly ssl?: MysqlSslConfig
}

const DEV_DEFAULTS: Readonly<
  Record<
    DatabaseDialect,
    {
      readonly host: string
      readonly port: number
      readonly user: string
      readonly password: string
      readonly database: string
    }
  >
> = {
  mysql: {
    host: '127.0.0.1',
    port: 3307,
    user: 'root',
    password: 'tango',
    database: 'tango_test'
  },
  postgres: {
    host: '127.0.0.1',
    port: 5433,
    user: 'postgres',
    password: 'tango',
    database: 'tango_test'
  }
}

/** The protocol default port, used when a `postgres://` URL omits one. */
const POSTGRES_URL_DEFAULT_PORT = 5432

function databaseNameFromProject(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'tango'
  )
}

function parseSslValue(value: string, source: string): MysqlSslConfig | undefined {
  switch (value.trim().toLowerCase()) {
    case 'true':
    case '1':
    case 'require':
      return { rejectUnauthorized: true }
    case 'skip-verify':
      return { rejectUnauthorized: false }
    case 'false':
    case '0':
    case 'disabled':
    case '':
      return undefined
    default:
      throw new Error(
        `Invalid ${source} value "${value}". Use true, skip-verify, or false.`
      )
  }
}

/**
 * libpq's `sslmode`. `require` encrypts and, unlike libpq, also verifies the
 * certificate — Tango never silently accepts an unverified peer; opt out with
 * `sslmode=no-verify` (node-postgres' spelling) or `ssl=skip-verify`.
 */
function parseSslMode(value: string, source: string): MysqlSslConfig | undefined {
  switch (value.trim().toLowerCase()) {
    case 'disable':
      return undefined
    case 'require':
    case 'verify-ca':
    case 'verify-full':
      return { rejectUnauthorized: true }
    case 'no-verify':
      return { rejectUnauthorized: false }
    default:
      throw new Error(
        `Invalid ${source} value "${value}". Use disable, require, verify-ca, verify-full, or no-verify.`
      )
  }
}

function parsePositiveInteger(value: string, source: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${source} value "${value}". Expected a positive integer.`)
  }
  return parsed
}

function parseDialect(value: string, source: string): DatabaseDialect {
  switch (value.trim().toLowerCase()) {
    case 'mysql':
      return 'mysql'
    case 'postgres':
    case 'postgresql':
      return 'postgres'
    default:
      throw new Error(`Invalid ${source} value "${value}". Use mysql or postgres.`)
  }
}

function dialectFromProtocol(protocol: string, source: string): DatabaseDialect {
  switch (protocol) {
    case 'mysql:':
      return 'mysql'
    case 'postgres:':
    case 'postgresql:':
      return 'postgres'
    default:
      throw new Error(
        `Invalid ${source}: expected a mysql://, postgres://, or postgresql:// URL, got "${protocol}//".`
      )
  }
}

function parseDatabaseUrl(raw: string, source: string): UrlParts {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`Invalid ${source}: not a valid URL.`)
  }
  const dialect = dialectFromProtocol(url.protocol, source)
  const database = url.pathname.replace(/^\//, '')
  const sslParam = url.searchParams.get('ssl')
  // `sslmode` is libpq's parameter; MySQL URLs keep their historical `ssl`-only parsing.
  const sslModeParam = dialect === 'postgres' ? url.searchParams.get('sslmode') : null
  const ssl =
    sslParam !== null
      ? parseSslValue(sslParam, `${source} ssl parameter`)
      : sslModeParam !== null
        ? parseSslMode(sslModeParam, `${source} sslmode parameter`)
        : undefined
  return {
    dialect,
    host: url.hostname.length > 0 ? url.hostname : undefined,
    port: url.port.length > 0 ? parsePositiveInteger(url.port, `${source} port`) : undefined,
    user: url.username.length > 0 ? decodeURIComponent(url.username) : undefined,
    password: url.password.length > 0 ? decodeURIComponent(url.password) : undefined,
    database: database.length > 0 ? database : undefined,
    ssl
  }
}

function normalizeSslOption(
  ssl: MysqlSslConfig | boolean | undefined
): MysqlSslConfig | undefined {
  if (ssl === undefined || ssl === false) {
    return undefined
  }
  return ssl === true ? { rejectUnauthorized: true } : ssl
}

function resolveDialect(
  options: DatabaseEnvOptions,
  url: UrlParts | undefined,
  urlSource: string,
  env: NodeJS.ProcessEnv
): DatabaseDialect {
  const explicit = options.dialect
  const fromEnv =
    env.TANGO_DB_DIALECT === undefined
      ? undefined
      : parseDialect(env.TANGO_DB_DIALECT, 'TANGO_DB_DIALECT')
  if (url !== undefined) {
    const declared = explicit ?? fromEnv
    if (declared !== undefined && declared !== url.dialect) {
      const via = explicit === undefined ? 'TANGO_DB_DIALECT' : 'the dialect option'
      throw new Error(
        `Conflicting database dialect: ${urlSource} is a ${url.dialect} URL but ${via} says ${declared}.`
      )
    }
    return url.dialect
  }
  return explicit ?? fromEnv ?? 'mysql'
}

/**
 * Resolve the database connection configuration — dialect included — from
 * explicit options and the environment. Throws when `NODE_ENV=production` and
 * any required setting would silently fall back to a development default.
 */
export function databaseConfigFromEnv(
  options: DatabaseEnvOptions = {},
  env: NodeJS.ProcessEnv = process.env
): DatabaseConnectionConfig {
  const rawUrl = env.TANGO_DATABASE_URL ?? env.DATABASE_URL
  const urlSource =
    env.TANGO_DATABASE_URL !== undefined ? 'TANGO_DATABASE_URL' : 'DATABASE_URL'
  const url = rawUrl === undefined ? undefined : parseDatabaseUrl(rawUrl, urlSource)
  const dialect = resolveDialect(options, url, urlSource, env)
  const defaults = DEV_DEFAULTS[dialect]

  const host = options.host ?? url?.host ?? env.TANGO_DB_HOST
  const port =
    options.port ??
    url?.port ??
    (env.TANGO_DB_PORT === undefined
      ? undefined
      : parsePositiveInteger(env.TANGO_DB_PORT, 'TANGO_DB_PORT')) ??
    // A postgres:// URL without a port means the protocol default, as in
    // every Postgres client. (MySQL keeps its historical fallback below.)
    (url !== undefined && dialect === 'postgres' ? POSTGRES_URL_DEFAULT_PORT : undefined)
  const user = options.user ?? url?.user ?? env.TANGO_DB_USER
  const password = options.password ?? url?.password ?? env.TANGO_DB_PASSWORD
  const database =
    options.database ??
    url?.database ??
    env.TANGO_DB_NAME ??
    (options.projectName === undefined
      ? undefined
      : databaseNameFromProject(options.projectName))
  const ssl =
    normalizeSslOption(options.ssl) ??
    url?.ssl ??
    (env.TANGO_DB_SSL === undefined
      ? undefined
      : parseSslValue(env.TANGO_DB_SSL, 'TANGO_DB_SSL'))
  const connectionLimit =
    options.connectionLimit ??
    (env.TANGO_DB_POOL_SIZE === undefined
      ? undefined
      : parsePositiveInteger(env.TANGO_DB_POOL_SIZE, 'TANGO_DB_POOL_SIZE')) ??
    // On serverless platforms every warm instance holds its own pool, so the
    // driver defaults (10 connections per instance) exhaust the database
    // under burst traffic. Vercel sets VERCEL=1; default to one connection
    // per instance there unless explicitly tuned.
    (env.VERCEL === undefined ? undefined : 1)

  if (env.NODE_ENV === 'production') {
    const missing: string[] = []
    if (host === undefined) {
      missing.push('TANGO_DB_HOST')
    }
    if (user === undefined) {
      missing.push('TANGO_DB_USER')
    }
    if (password === undefined) {
      missing.push('TANGO_DB_PASSWORD')
    }
    if (database === undefined) {
      missing.push('TANGO_DB_NAME')
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing database configuration in production: ${missing.join(', ')}. ` +
          'Tango refuses to fall back to development defaults when NODE_ENV=production. ' +
          'Set the TANGO_DB_* variables or TANGO_DATABASE_URL.'
      )
    }
  }

  return {
    dialect,
    host: host ?? defaults.host,
    port: port ?? defaults.port,
    user: user ?? defaults.user,
    password: password ?? defaults.password,
    database: database ?? defaults.database,
    ...(ssl === undefined ? {} : { ssl }),
    ...(connectionLimit === undefined ? {} : { connectionLimit })
  }
}

/**
 * Resolve a MySQL connection configuration. Same rules as
 * `databaseConfigFromEnv`, but the dialect is pinned to MySQL: a
 * `postgres://` URL or `TANGO_DB_DIALECT=postgres` is an error here.
 */
export function mysqlConfigFromEnv(
  options: MysqlEnvOptions = {},
  env: NodeJS.ProcessEnv = process.env
): MysqlConnectionConfig {
  const rawUrl = env.TANGO_DATABASE_URL ?? env.DATABASE_URL
  if (rawUrl !== undefined) {
    const source = env.TANGO_DATABASE_URL !== undefined ? 'TANGO_DATABASE_URL' : 'DATABASE_URL'
    if (parseDatabaseUrl(rawUrl, source).dialect !== 'mysql') {
      throw new Error(
        `Invalid ${source}: expected a mysql:// URL. Use databaseConfigFromEnv() / databaseFromEnv() for PostgreSQL.`
      )
    }
  }
  const { dialect, ...config } = databaseConfigFromEnv({ ...options, dialect: 'mysql' }, env)
  if (dialect !== 'mysql') {
    throw new Error('mysqlConfigFromEnv resolved a non-MySQL dialect.')
  }
  return config
}
