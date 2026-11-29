import type {
  Fields,
  InferInsert,
  InferSelect,
  InferUpdate,
  Lookups,
  Relations,
  SelectRelatedPath,
  SelectRelatedResult
} from '@tango-ts/core-types'

import { randomUUID } from 'node:crypto'

import { getConnection } from './connection.js'
import { dialectOf } from './dialect.js'
import { Field } from './fields.js'
import { QuerySet } from './queryset.js'
import { Relation } from './relations.js'
import { modelMeta, toDatabaseValues, withAutoNow, type ModelMeta } from './values.js'

type NoRelations = Record<never, never>

export interface RelationSpec {
  readonly name: string
  readonly kind: 'belongsTo' | 'hasMany'
  readonly localColumn: string
  readonly target: () => {
    readonly tableName: string
    readonly fields?: Fields
    readonly relations?: Relations
  }
  readonly targetColumn: string
}

/**
 * The logical relation name a FK column exposes (the runtime twin of
 * `RelationName` in `@tango-ts/core-types`): the column with its FK suffix
 * stripped — `authorId` -> `author`, `author_id` -> `author`.
 */
export function relationNameFor(column: string, configured?: string): string {
  if (configured !== undefined) {
    return configured
  }
  if (column.endsWith('_id')) {
    return column.slice(0, -3)
  }
  return column.endsWith('Id') ? column.slice(0, -2) : column
}

/**
 * The default manager (`Model.objects`). Provides the declarative query entrypoints;
 * all heavy lifting lives in the lazy `QuerySet`. Types flow from the model's field
 * map — `objects.filter`, `.create`, etc. are all inferred (DESIGN_PRINCIPLES.md P2).
 */
export class Manager<F extends Fields, R extends Relations = NoRelations> {
  private readonly relations: readonly RelationSpec[]
  private readonly meta: ModelMeta

  constructor(
    private readonly tableName: string,
    fields: F,
    declaredRelations: R
  ) {
    const relations: RelationSpec[] = []
    for (const [name, field] of Object.entries(fields)) {
      const { spec } = field as Field
      if (spec.references !== undefined) {
        relations.push({
          name: relationNameFor(name, spec.references.relationName),
          kind: 'belongsTo',
          localColumn: name,
          target: spec.references.target,
          targetColumn: spec.references.column
        })
      }
    }
    for (const [name, relationDef] of Object.entries(declaredRelations)) {
      const relation = relationDef as Relation<Fields, boolean>
      if (relation.spec.kind === 'hasMany') {
        relations.push({
          name,
          kind: 'hasMany',
          localColumn: 'id',
          target: relation.spec.target,
          targetColumn: relation.spec.foreignKey
        })
      }
    }
    this.relations = relations
    this.meta = modelMeta(fields)
  }

  all(): QuerySet<InferSelect<F>, Lookups<F, R>, SelectRelatedPath<F, R>, InferUpdate<F>> {
    return new QuerySet<InferSelect<F>, Lookups<F, R>, SelectRelatedPath<F, R>, InferUpdate<F>>(
      this.tableName,
      this.relations,
      undefined,
      this.meta
    )
  }

  filter(
    lookups: Lookups<F, R>
  ): QuerySet<InferSelect<F>, Lookups<F, R>, SelectRelatedPath<F, R>, InferUpdate<F>> {
    return this.all().filter(lookups)
  }

  exclude(
    lookups: Lookups<F, R>
  ): QuerySet<InferSelect<F>, Lookups<F, R>, SelectRelatedPath<F, R>, InferUpdate<F>> {
    return this.all().exclude(lookups)
  }

  get(lookups: Lookups<F, R>): Promise<InferSelect<F>> {
    return this.all().get(lookups)
  }

  count(): Promise<number> {
    return this.all().count()
  }

  selectRelated<Path extends SelectRelatedPath<F, R> & string>(
    path: Path
  ): QuerySet<
    SelectRelatedResult<InferSelect<F>, F, R, Path>,
    Lookups<F, R>,
    SelectRelatedPath<F, R>,
    InferUpdate<F>
  > {
    return this.all().selectRelated<
      Path,
      SelectRelatedResult<InferSelect<F>, F, R, Path>
    >(path)
  }

  async create(data: InferInsert<F>): Promise<InferSelect<F>> {
    const db = getConnection()
    const { pkColumn, pkAutoIncrement, pkDefaultRandom } = this.meta
    const input: Record<string, unknown> = { ...(data as Record<string, unknown>) }

    if (dialectOf(db) === 'postgres') {
      // One round trip: Postgres hands back the stored row (defaults,
      // identity values, generated UUIDs, and all) via RETURNING.
      const row = await db
        .insertInto(this.tableName)
        .values(toDatabaseValues(this.meta, input))
        .returningAll()
        .executeTakeFirstOrThrow()
      return row as InferSelect<F>
    }

    // MySQL has no RETURNING, so a generated UUID primary key is generated
    // here, where the row can be read back by it; the column's DEFAULT
    // (uuid()) still covers inserts made outside the ORM.
    if (pkColumn !== undefined && pkDefaultRandom && input[pkColumn] === undefined) {
      input[pkColumn] = randomUUID()
    }

    const result = await db
      .insertInto(this.tableName)
      .values(toDatabaseValues(this.meta, input))
      .executeTakeFirstOrThrow()

    if (pkColumn !== undefined && pkAutoIncrement && result.insertId !== undefined) {
      const row = await db
        .selectFrom(this.tableName)
        .selectAll()
        .where(pkColumn, '=', Number(result.insertId))
        .executeTakeFirstOrThrow()
      return row as InferSelect<F>
    }

    if (pkColumn !== undefined) {
      const row = await db
        .selectFrom(this.tableName)
        .selectAll()
        .where(pkColumn, '=', input[pkColumn])
        .executeTakeFirstOrThrow()
      return row as InferSelect<F>
    }

    return data as unknown as InferSelect<F>
  }

  /**
   * Update the rows matching exact `lookups` and return the refreshed row
   * (raises `DoesNotExist` / `MultipleObjectsReturned` like `get()`). Unlike
   * Django's `Model.objects.update(**kwargs)` — which updates every row and
   * returns a count — this is a single-row convenience. For Django's
   * row-count semantics (optimistic concurrency, bulk updates) use
   * `Model.objects.filter(...).update(values)`.
   */
  async update(
    lookups: Lookups<F, R>,
    data: InferUpdate<F>
  ): Promise<InferSelect<F>> {
    const db = getConnection()
    const values = withAutoNow(
      this.meta,
      dialectOf(db),
      toDatabaseValues(this.meta, data)
    )
    let query = db.updateTable(this.tableName).set(values)
    for (const [key, value] of Object.entries(lookups as Record<string, unknown>)) {
      if (key.includes('__')) {
        throw new Error('Manager.update currently supports exact lookups only.')
      }
      query = query.where(key, '=', value)
    }
    await query.execute()
    return this.get(lookups)
  }

  async delete(lookups: Lookups<F, R>): Promise<void> {
    const db = getConnection()
    let query = db.deleteFrom(this.tableName)
    for (const [key, value] of Object.entries(lookups as Record<string, unknown>)) {
      if (key.includes('__')) {
        throw new Error('Manager.delete currently supports exact lookups only.')
      }
      query = query.where(key, '=', value)
    }
    await query.execute()
  }
}

/** Column groups that must be unique together, each naming the model's fields. */
export type UniqueTogether<F extends Fields> = readonly (readonly (keyof F & string)[])[]

/** A declared model: its table name, field map, and default manager. */
export interface Model<
  Name extends string,
  F extends Fields,
  R extends Relations = NoRelations
> {
  readonly tableName: Name
  readonly fields: F
  readonly relations: R
  /** Multi-column unique constraints (Django's `unique_together`). */
  readonly uniqueTogether: UniqueTogether<F>
  readonly objects: Manager<F, R>
}

export interface ModelOptions<
  R extends Relations = NoRelations,
  F extends Fields = Fields
> {
  readonly relations?: R
  /**
   * Column groups that must be unique together — Django's `unique_together`
   * (or a `UniqueConstraint` over several fields). Migrations create one
   * constraint per group, named `<table>_<col>_<col>_uniq`.
   *
   *   model('city_log', { ... }, { uniqueTogether: [['cityId', 'seq']] })
   */
  readonly uniqueTogether?: UniqueTogether<F>
}

/**
 * Declare a model. This is the single source of truth from which every type
 * (select / insert / update / lookups) and the runtime manager are derived.
 *
 * ```ts
 * const User = model('users', {
 *   id: f.int().primaryKey().autoIncrement(),
 *   email: f.varchar(255).unique(),
 *   age: f.int().nullable()
 * })
 * ```
 */
export function model<
  Name extends string,
  F extends Fields,
  R extends Relations = NoRelations
>(
  tableName: Name,
  fields: F,
  options: ModelOptions<R, NoInfer<F>> = {}
): Model<Name, F, R> {
  const relations = (options.relations ?? {}) as R
  const uniqueTogether = options.uniqueTogether ?? []
  for (const group of uniqueTogether) {
    if (group.length === 0) {
      throw new Error(`Empty uniqueTogether group on ${tableName}.`)
    }
    for (const column of group) {
      if (!(column in fields)) {
        throw new Error(`uniqueTogether on ${tableName} names unknown field "${column}".`)
      }
    }
  }
  return {
    tableName,
    fields,
    relations,
    uniqueTogether,
    objects: new Manager<F, R>(tableName, fields, relations)
  }
}
