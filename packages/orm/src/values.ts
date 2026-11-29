import type { Fields } from '@tango-ts/core-types'
import { sql } from 'kysely'

import type { DatabaseDialect } from './dialect.js'
import { Field } from './fields.js'

/**
 * The per-model facts the write path needs, computed once when the model is
 * declared. Foreign-key fields are skipped without reading their `columnType`
 * (it resolves lazily from a target that may not be declared yet).
 */
export interface ModelMeta {
  readonly pkColumn?: string
  readonly pkAutoIncrement: boolean
  /** Primary key is `f.uuid().defaultRandom()`. */
  readonly pkDefaultRandom: boolean
  readonly jsonColumns: ReadonlySet<string>
  readonly autoNowColumns: readonly string[]
}

export const EMPTY_META: ModelMeta = {
  pkAutoIncrement: false,
  pkDefaultRandom: false,
  jsonColumns: new Set(),
  autoNowColumns: []
}

export function modelMeta(fields: Fields): ModelMeta {
  let pkColumn: string | undefined
  let pkAutoIncrement = false
  let pkDefaultRandom = false
  const jsonColumns = new Set<string>()
  const autoNowColumns: string[] = []
  for (const [name, fieldDef] of Object.entries(fields)) {
    const { spec } = fieldDef as Field
    if (spec.primaryKey) {
      pkColumn = name
      pkAutoIncrement = spec.autoIncrement
      pkDefaultRandom = spec.defaultRandom === true
    }
    if (spec.autoNow === true) {
      autoNowColumns.push(name)
    }
    if (spec.references === undefined && spec.columnType === 'json') {
      jsonColumns.add(name)
    }
  }
  return {
    ...(pkColumn === undefined ? {} : { pkColumn }),
    pkAutoIncrement,
    pkDefaultRandom,
    jsonColumns,
    autoNowColumns
  }
}

/**
 * Values as the driver must receive them. JSON documents are serialized here:
 * left to the drivers, `pg` would send a JS array as a Postgres array literal
 * and `mysql2` would expand an object into `key = value` pairs. A JS `null` is
 * SQL NULL (Django's JSONField behaves the same).
 */
export function toDatabaseValues(
  meta: ModelMeta,
  data: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const values: Record<string, unknown> = { ...data }
  for (const column of meta.jsonColumns) {
    const value = values[column]
    if (value !== undefined && value !== null) {
      values[column] = JSON.stringify(value)
    }
  }
  return values
}

/**
 * `autoNow` columns are refreshed on every update. MySQL does it in the
 * column DDL (`ON UPDATE CURRENT_TIMESTAMP`); Postgres has no such clause, so
 * the ORM sets them — unless the caller supplied a value explicitly.
 */
export function withAutoNow(
  meta: ModelMeta,
  dialect: DatabaseDialect,
  values: Record<string, unknown>
): Record<string, unknown> {
  if (dialect !== 'postgres') {
    return values
  }
  const out = { ...values }
  for (const column of meta.autoNowColumns) {
    if (!(column in out)) {
      out[column] = sql`current_timestamp`
    }
  }
  return out
}
