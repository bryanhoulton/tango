import { dialectOf, type ColumnType, type LooseDatabase } from '@tango-ts/orm'
import { sql, type Kysely } from 'kysely'

import type { ColumnSnapshot, SchemaSnapshot, TableSnapshot } from './snapshot.js'

interface ColumnRow {
  tableName: string
  name: string
  dataType: string
  columnType: string
  isNullable: string
  extra: string
  charLen: number | string | null
  columnDefault: string | null
}

interface PostgresColumnRow {
  tableName: string
  name: string
  dataType: string
  udtName: string
  isNullable: string
  isIdentity: string
  charLen: number | string | null
  columnDefault: string | null
}

interface ConstraintRow {
  tableName: string
  type: string
  name: string
  columnName: string
}

interface ForeignKeyRow {
  tableName: string
  name: string
  columnName: string
  referencedTable: string
  referencedColumn: string
  deleteRule: string
}

function mapMysqlType(dataType: string, columnType: string): ColumnType {
  const dt = dataType.toLowerCase()
  if (dt === 'tinyint' && columnType.toLowerCase() === 'tinyint(1)') {
    return 'boolean'
  }
  if (dt === 'bigint') {
    return 'bigint'
  }
  if (['int', 'tinyint', 'smallint', 'mediumint'].includes(dt)) {
    return 'int'
  }
  if (dt === 'json') {
    return 'json'
  }
  // Tango renders f.uuid() as char(36) on MySQL; it never emits char otherwise.
  if (dt === 'char' && columnType.toLowerCase() === 'char(36)') {
    return 'uuid'
  }
  if (['double', 'float', 'decimal'].includes(dt)) {
    return 'float'
  }
  if (dt === 'varchar' || dt === 'char') {
    return 'varchar'
  }
  if (dt.includes('text')) {
    return 'text'
  }
  if (dt === 'datetime' || dt === 'timestamp') {
    return 'datetime'
  }
  if (dt === 'date') {
    return 'date'
  }
  throw new Error(
    `Unsupported MySQL type during introspection: ${dataType} (${columnType})`
  )
}

function mapPostgresType(dataType: string, udtName: string): ColumnType {
  switch (dataType.toLowerCase()) {
    case 'integer':
    case 'smallint':
      return 'int'
    case 'bigint':
      return 'bigint'
    case 'jsonb':
    case 'json':
      return 'json'
    case 'uuid':
      return 'uuid'
    case 'double precision':
    case 'real':
    case 'numeric':
      return 'float'
    case 'character varying':
    case 'character':
      return 'varchar'
    case 'text':
      return 'text'
    case 'boolean':
      return 'boolean'
    case 'timestamp with time zone':
    case 'timestamp without time zone':
      return 'datetime'
    case 'date':
      return 'date'
    default:
      throw new Error(
        `Unsupported PostgreSQL type during introspection: ${dataType} (${udtName})`
      )
  }
}

interface IntrospectedRows {
  readonly columns: readonly ColumnSnapshot[]
  readonly columnTables: readonly string[]
  readonly constraints: readonly ConstraintRow[]
  readonly foreignKeys: readonly ForeignKeyRow[]
}

/**
 * Read the live schema of the current database into a `SchemaSnapshot`. Used to
 * verify migrations (does the DB match the models?) and to detect manual drift.
 * Both dialects introspect to the same dialect-neutral snapshot, so a model
 * round-trips identically on MySQL and Postgres.
 */
export async function introspectSchema(
  db: Kysely<LooseDatabase>
): Promise<SchemaSnapshot> {
  const rows =
    dialectOf(db) === 'postgres' ? await introspectPostgres(db) : await introspectMysql(db)
  return assembleSnapshot(rows)
}

async function introspectMysql(db: Kysely<LooseDatabase>): Promise<IntrospectedRows> {
  const columns = await sql<ColumnRow>`
    select
      TABLE_NAME as tableName,
      COLUMN_NAME as name,
      DATA_TYPE as dataType,
      COLUMN_TYPE as columnType,
      IS_NULLABLE as isNullable,
      EXTRA as extra,
      CHARACTER_MAXIMUM_LENGTH as charLen,
      COLUMN_DEFAULT as columnDefault
    from information_schema.columns
    where TABLE_SCHEMA = database()
    order by TABLE_NAME, ORDINAL_POSITION
  `.execute(db)

  const constraints = await sql<ConstraintRow>`
    select
      tc.TABLE_NAME as tableName,
      tc.CONSTRAINT_TYPE as type,
      tc.CONSTRAINT_NAME as name,
      kcu.COLUMN_NAME as columnName
    from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu
      on tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
     and tc.TABLE_NAME = kcu.TABLE_NAME
     and tc.TABLE_SCHEMA = kcu.TABLE_SCHEMA
    where tc.TABLE_SCHEMA = database()
      and tc.CONSTRAINT_TYPE in ('PRIMARY KEY', 'UNIQUE')
    order by tc.TABLE_NAME, tc.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
  `.execute(db)

  const foreignKeys = await sql<ForeignKeyRow>`
    select
      kcu.TABLE_NAME as tableName,
      kcu.CONSTRAINT_NAME as name,
      kcu.COLUMN_NAME as columnName,
      kcu.REFERENCED_TABLE_NAME as referencedTable,
      kcu.REFERENCED_COLUMN_NAME as referencedColumn,
      rc.DELETE_RULE as deleteRule
    from information_schema.key_column_usage kcu
    join information_schema.referential_constraints rc
      on kcu.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
     and kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
    where kcu.TABLE_SCHEMA = database()
      and kcu.REFERENCED_TABLE_NAME is not null
    order by kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
  `.execute(db)

  return {
    columns: columns.rows.map((row) => {
      const column: ColumnSnapshot = {
        name: row.name,
        type: mapMysqlType(row.dataType, row.columnType),
        nullable: row.isNullable === 'YES',
        hasDefault: row.columnDefault !== null,
        autoIncrement: row.extra.toLowerCase().includes('auto_increment'),
        primaryKey: false,
        unique: false
      }
      if (column.type === 'varchar' && row.charLen !== null) {
        column.maxLength = Number(row.charLen)
      }
      return column
    }),
    columnTables: columns.rows.map((row) => row.tableName),
    constraints: constraints.rows,
    foreignKeys: foreignKeys.rows
  }
}

async function introspectPostgres(db: Kysely<LooseDatabase>): Promise<IntrospectedRows> {
  const columns = await sql<PostgresColumnRow>`
    select
      c.table_name as "tableName",
      c.column_name as "name",
      c.data_type as "dataType",
      c.udt_name as "udtName",
      c.is_nullable as "isNullable",
      c.is_identity as "isIdentity",
      c.character_maximum_length as "charLen",
      c.column_default as "columnDefault"
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema
     and t.table_name = c.table_name
    where c.table_schema = current_schema()
      and t.table_type = 'BASE TABLE'
    order by c.table_name, c.ordinal_position
  `.execute(db)

  // pg_catalog rather than information_schema for constraints: it pairs
  // multi-column foreign-key columns positionally (conkey/confkey).
  const constraints = await sql<ConstraintRow>`
    select
      tbl.relname as "tableName",
      case con.contype when 'p' then 'PRIMARY KEY' else 'UNIQUE' end as "type",
      con.conname as "name",
      att.attname as "columnName"
    from pg_constraint con
    join pg_class tbl on tbl.oid = con.conrelid
    join pg_namespace ns on ns.oid = tbl.relnamespace
    cross join lateral unnest(con.conkey) with ordinality as k(attnum, ord)
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum
    where ns.nspname = current_schema()
      and con.contype in ('p', 'u')
    order by tbl.relname, con.conname, k.ord
  `.execute(db)

  const foreignKeys = await sql<ForeignKeyRow>`
    select
      tbl.relname as "tableName",
      con.conname as "name",
      att.attname as "columnName",
      ref.relname as "referencedTable",
      ratt.attname as "referencedColumn",
      case con.confdeltype
        when 'c' then 'CASCADE'
        when 'n' then 'SET NULL'
        when 'd' then 'SET DEFAULT'
        when 'r' then 'RESTRICT'
        else 'NO ACTION'
      end as "deleteRule"
    from pg_constraint con
    join pg_class tbl on tbl.oid = con.conrelid
    join pg_namespace ns on ns.oid = tbl.relnamespace
    join pg_class ref on ref.oid = con.confrelid
    cross join lateral unnest(con.conkey, con.confkey) with ordinality as k(attnum, refattnum, ord)
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum
    join pg_attribute ratt on ratt.attrelid = con.confrelid and ratt.attnum = k.refattnum
    where ns.nspname = current_schema()
      and con.contype = 'f'
    order by tbl.relname, con.conname, k.ord
  `.execute(db)

  return {
    columns: columns.rows.map((row) => {
      const autoIncrement =
        row.isIdentity === 'YES' || (row.columnDefault?.startsWith('nextval(') ?? false)
      const column: ColumnSnapshot = {
        name: row.name,
        type: mapPostgresType(row.dataType, row.udtName),
        nullable: row.isNullable === 'YES',
        hasDefault: row.columnDefault !== null || autoIncrement,
        autoIncrement,
        primaryKey: false,
        unique: false
      }
      if (column.type === 'varchar' && row.charLen !== null) {
        column.maxLength = Number(row.charLen)
      }
      return column
    }),
    columnTables: columns.rows.map((row) => row.tableName),
    constraints: constraints.rows,
    foreignKeys: foreignKeys.rows
  }
}

function assembleSnapshot(rows: IntrospectedRows): SchemaSnapshot {
  const tables: Record<string, TableSnapshot> = {}

  rows.columns.forEach((column, index) => {
    const tableName = rows.columnTables[index]
    if (tableName === undefined) {
      return
    }
    const table = tables[tableName] ?? {
      name: tableName,
      columns: {},
      primaryKey: [],
      uniques: [],
      foreignKeys: []
    }
    table.columns[column.name] = column
    tables[tableName] = table
  })

  const uniqueGroups: Record<string, Record<string, string[]>> = {}

  for (const row of rows.constraints) {
    const table = tables[row.tableName]
    if (table === undefined) {
      continue
    }
    if (row.type === 'PRIMARY KEY') {
      table.primaryKey.push(row.columnName)
      const column = table.columns[row.columnName]
      if (column !== undefined) {
        column.primaryKey = true
      }
    } else {
      const byName = uniqueGroups[row.tableName] ?? {}
      const cols = byName[row.name] ?? []
      cols.push(row.columnName)
      byName[row.name] = cols
      uniqueGroups[row.tableName] = byName
    }
  }

  for (const [tableName, byName] of Object.entries(uniqueGroups)) {
    const table = tables[tableName]
    if (table === undefined) {
      continue
    }
    for (const cols of Object.values(byName)) {
      table.uniques.push(cols)
      const [single] = cols
      if (cols.length === 1 && single !== undefined) {
        const column = table.columns[single]
        if (column !== undefined) {
          column.unique = true
        }
      }
    }
  }

  const fkGroups: Record<
    string,
    Record<
      string,
      {
        columns: string[]
        referencesTable: string
        referencesColumns: string[]
        onDelete?: string
      }
    >
  > = {}

  for (const row of rows.foreignKeys) {
    const byName = fkGroups[row.tableName] ?? {}
    const existing = byName[row.name] ?? {
      columns: [],
      referencesTable: row.referencedTable,
      referencesColumns: []
    }
    existing.columns.push(row.columnName)
    existing.referencesColumns.push(row.referencedColumn)
    const deleteRule = row.deleteRule.toLowerCase()
    if (deleteRule !== 'restrict' && deleteRule !== 'no action') {
      existing.onDelete = deleteRule
    }
    byName[row.name] = existing
    fkGroups[row.tableName] = byName
  }

  for (const [tableName, byName] of Object.entries(fkGroups)) {
    const table = tables[tableName]
    if (table === undefined) {
      continue
    }
    for (const [name, fk] of Object.entries(byName)) {
      table.foreignKeys.push({
        name,
        columns: fk.columns,
        referencesTable: fk.referencesTable,
        referencesColumns: fk.referencesColumns,
        onDelete: fk.onDelete
      })
    }
  }

  return { version: 1, tables }
}
