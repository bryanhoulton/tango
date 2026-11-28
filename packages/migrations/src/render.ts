import type { DatabaseDialect } from '@tango-ts/orm'

import type { RenderedSql } from './ddl.js'
import { renderMysqlColumnDefinition, renderMysqlOperation } from './mysql.js'
import type { Operation } from './operations.js'
import { renderPostgresColumnDefinition, renderPostgresOperation } from './postgres.js'
import type { ColumnSnapshot } from './snapshot.js'

/**
 * Render a single column definition for `dialect` (MySQL unless told
 * otherwise, so existing callers keep their exact output).
 */
export function renderColumnDefinition(
  column: ColumnSnapshot,
  dialect: DatabaseDialect = 'mysql'
): string {
  return dialect === 'postgres'
    ? renderPostgresColumnDefinition(column)
    : renderMysqlColumnDefinition(column)
}

/** Render one operation to forward + reverse DDL for `dialect` (default MySQL). */
export function renderOperation(
  op: Operation,
  dialect: DatabaseDialect = 'mysql'
): RenderedSql {
  return dialect === 'postgres' ? renderPostgresOperation(op) : renderMysqlOperation(op)
}

/** Render a full ordered operation list. Reversal runs operations back-to-front. */
export function renderOperations(
  operations: Operation[],
  dialect: DatabaseDialect = 'mysql'
): RenderedSql {
  const up: string[] = []
  for (const op of operations) {
    up.push(...renderOperation(op, dialect).up)
  }
  const down: string[] = []
  for (const op of [...operations].reverse()) {
    down.push(...renderOperation(op, dialect).down)
  }
  return { up, down }
}
