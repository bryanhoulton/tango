/** SQL produced for an operation: forward statements and their inverse. */
export interface RenderedSql {
  up: string[]
  down: string[]
}

/** Deterministic name for a unique constraint so up/down agree. */
export function uniqueName(table: string, columns: string[]): string {
  return `${table}_${columns.join('_')}_uniq`
}
