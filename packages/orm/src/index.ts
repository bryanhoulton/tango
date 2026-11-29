export { BIGINT_SAFE_MAX, f, Field } from './fields.js'
export type {
  ColumnType,
  JsonValue,
  FieldSpec,
  ReferenceSpec,
  ReferenceTarget,
  ReferentialAction
} from './fields.js'
export { model, Manager, relationNameFor } from './model.js'
export type { Model, ModelOptions, RelationSpec, UniqueTogether } from './model.js'
export { r, Relation } from './relations.js'
export type { HasManySpec, RelationMap, RelationTarget } from './relations.js'
export { defineApp } from './registry.js'
export type { AnyModel, TangoApp, TangoAppConfig } from './registry.js'
export { QuerySet, parseLookup } from './queryset.js'
export type { OrderingKey } from './queryset.js'
export { databaseConfigFromEnv, mysqlConfigFromEnv } from './env.js'
export type {
  DatabaseConnectionConfig,
  DatabaseEnvOptions,
  DatabaseSslConfig,
  MysqlConnectionConfig,
  MysqlEnvOptions,
  MysqlSslConfig,
  PostgresConnectionConfig
} from './env.js'
export { DoesNotExist, MultipleObjectsReturned } from './errors.js'
export {
  atomic,
  createConnection,
  createMysqlConnection,
  createPostgresConnection,
  getConnection,
  withConnection
} from './connection.js'
export {
  COMPILE_ONLY,
  COMPILE_ONLY_POSTGRES,
  compileOnly,
  DATABASE_DIALECTS,
  dialectOf
} from './dialect.js'
export type { DatabaseDialect } from './dialect.js'
export type { ActiveConnection, LooseDatabase, LooseRow } from './connection.js'

// Re-export the inferred ORM types so consumers import them from one place.
export type {
  InferInsert,
  InferSelect,
  InferUpdate,
  LookupKind,
  Lookups
} from '@tango-ts/core-types'
