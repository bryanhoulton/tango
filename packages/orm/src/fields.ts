import type {
  FieldDef,
  FieldValue,
  Fields,
  LookupKind,
  LookupKindMarker,
  Relations
} from '@tango-ts/core-types'

/** Logical column types; migrations render each one per dialect. */
export type ColumnType =
  | 'int'
  | 'bigint'
  | 'float'
  | 'varchar'
  | 'text'
  | 'boolean'
  | 'datetime'
  | 'date'
  | 'json'
  | 'uuid'

/** Any JSON value — the default document type of `f.json()`. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/** MySQL referential actions supported by the first FK slice. */
export type ReferentialAction =
  | 'cascade'
  | 'restrict'
  | 'set null'
  | 'no action'

/** Minimal shape needed to resolve a referenced model without importing Model. */
export interface ReferenceTarget {
  readonly tableName: string
  readonly fields?: Fields
  readonly relations?: Relations
}

/** Runtime metadata for a foreign key constraint. */
export interface ReferenceSpec {
  readonly target: () => ReferenceTarget
  readonly column: string
  readonly relationName?: string
  readonly onDelete?: ReferentialAction
  /**
   * When `false`, migrations emit a plain column without FOREIGN KEY DDL
   * (Django's `db_constraint=False`). The reference still powers joins and
   * typing — only the database-level constraint is skipped. Required on
   * databases that reject FK constraints, like PlanetScale (Vitess).
   */
  readonly dbConstraint?: boolean
}

/** Runtime metadata describing a single column. Read by migrations and managers. */
export interface FieldSpec {
  readonly columnType: ColumnType
  readonly nullable: boolean
  /** Optional on insert: DB default, auto-increment, or auto-now. */
  readonly hasDefault: boolean
  readonly primaryKey: boolean
  readonly autoIncrement: boolean
  readonly unique: boolean
  readonly maxLength?: number
  readonly defaultValue?: unknown
  readonly autoNow?: boolean
  readonly autoNowAdd?: boolean
  /**
   * `uuid` columns only: the database generates a random UUID when none is
   * given (`gen_random_uuid()` on Postgres, `uuid()` on MySQL).
   */
  readonly defaultRandom?: boolean
  readonly references?: ReferenceSpec
  /**
   * Allowed values for this column (Django's `choices`). Pure metadata: the
   * column DDL is unchanged — serializers validate against it, OpenAPI emits
   * an `enum`, and the admin renders selects.
   */
  readonly choices?: readonly (string | number)[]
}

const BASE: Omit<FieldSpec, 'columnType'> = {
  nullable: false,
  hasDefault: false,
  primaryKey: false,
  autoIncrement: false,
  unique: false
}

/**
 * Copy a spec preserving property descriptors. Foreign-key specs resolve
 * `columnType`/`maxLength` lazily from the referenced column (the target is a
 * thunk that may not exist yet while models are being declared), so a plain
 * spread — which would invoke those getters — is not safe here.
 */
function copySpec(spec: FieldSpec, changes: Partial<FieldSpec>): FieldSpec {
  const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(spec)) as FieldSpec
  return Object.assign(copy, changes)
}

/**
 * Runtime field builder. Its first four type parameters mirror `FieldDef`
 * exactly so the inference engine in `@tango-ts/core-types` can read a model's
 * shape; `Kind` is the `LookupKind` marker that narrows which lookups the field
 * supports. The phantom markers are `declare`d (zero runtime). Builder methods
 * are immutable: each returns a new `Field` carrying the updated type parameters.
 */
export class Field<
  TsType = unknown,
  Nullable extends boolean = false,
  HasDefault extends boolean = false,
  RelatedFields extends Fields | undefined = undefined,
  Kind extends LookupKind = 'scalar'
> implements FieldDef<TsType, Nullable, HasDefault, RelatedFields>, LookupKindMarker<Kind>
{
  declare readonly __tsType: TsType
  declare readonly __nullable: Nullable
  declare readonly __hasDefault: HasDefault
  declare readonly __relatedFields: RelatedFields
  declare readonly __lookupKind: Kind

  constructor(readonly spec: FieldSpec) {}

  private patch<N extends boolean = Nullable, D extends boolean = HasDefault>(
    changes: Partial<FieldSpec>
  ): Field<TsType, N, D, RelatedFields, Kind> {
    return new Field<TsType, N, D, RelatedFields, Kind>(copySpec(this.spec, changes))
  }

  nullable(): Field<TsType, true, HasDefault, RelatedFields, Kind> {
    return this.patch<true, HasDefault>({ nullable: true })
  }

  primaryKey(): Field<TsType, Nullable, HasDefault, RelatedFields, Kind> {
    return this.patch({ primaryKey: true })
  }

  autoIncrement(): Field<TsType, Nullable, true, RelatedFields, Kind> {
    return this.patch<Nullable, true>({ autoIncrement: true, hasDefault: true })
  }

  unique(): Field<TsType, Nullable, HasDefault, RelatedFields, Kind> {
    return this.patch({ unique: true })
  }

  default(value: TsType): Field<TsType, Nullable, true, RelatedFields, Kind> {
    return this.patch<Nullable, true>({ hasDefault: true, defaultValue: value })
  }

  /** Set on create only (`auto_now_add`). Marks the field optional on insert. */
  autoNowAdd(): Field<TsType, Nullable, true, RelatedFields, Kind> {
    return this.patch<Nullable, true>({ hasDefault: true, autoNowAdd: true })
  }

  /** Set on every save (`auto_now`). Marks the field optional on insert. */
  autoNow(): Field<TsType, Nullable, true, RelatedFields, Kind> {
    return this.patch<Nullable, true>({ hasDefault: true, autoNow: true })
  }

  /**
   * `f.uuid()` only: let the database generate a random UUID when none is
   * given — `gen_random_uuid()` on Postgres, `uuid()` on MySQL. On MySQL, which
   * has no `RETURNING`, `create()` generates the primary key client-side
   * (`crypto.randomUUID()`) so it can read the row back. Marks the field
   * optional on insert.
   */
  defaultRandom(
    this: Field<TsType, Nullable, HasDefault, RelatedFields, 'uuid'>
  ): Field<TsType, Nullable, true, RelatedFields, 'uuid'> {
    if (this.spec.columnType !== 'uuid') {
      throw new Error('defaultRandom() is only valid on f.uuid() fields.')
    }
    return new Field<TsType, Nullable, true, RelatedFields, 'uuid'>(
      copySpec(this.spec, { hasDefault: true, defaultRandom: true })
    )
  }

  /**
   * Restrict the column to a fixed set of values (Django's `choices`). Pure
   * metadata — the column type is unchanged — but the field's TypeScript type
   * narrows to the literal union, serializers reject values outside the set,
   * OpenAPI emits an `enum`, and the admin renders a select.
   *
   *   status: f.varchar(20).choices(['draft', 'published']).default('draft')
   */
  choices<const C extends readonly (TsType & (string | number))[]>(
    values: C
  ): Field<C[number], Nullable, HasDefault, RelatedFields, Kind> {
    return new Field<C[number], Nullable, HasDefault, RelatedFields, Kind>(
      copySpec(this.spec, { choices: values })
    )
  }
}

/** The `LookupKind` a field type carries (`scalar` when unmarked). */
type KindOfField<F> = F extends { readonly __lookupKind: infer K extends LookupKind }
  ? K
  : 'scalar'

/** The largest integer a `f.bigint()` value may hold: JS numbers are exact up to here. */
export const BIGINT_SAFE_MAX = Number.MAX_SAFE_INTEGER

function referencedSpec(target: () => ReferenceTarget, column: string): FieldSpec {
  const field = target().fields?.[column]
  if (!(field instanceof Field)) {
    throw new Error(
      `Foreign key references unknown column "${column}" on ${target().tableName}.`
    )
  }
  return field.spec
}

/**
 * A foreign key's spec. Its column type (and varchar length) is the referenced
 * column's — a FK to a uuid primary key is a uuid column — resolved lazily so
 * the target may be declared later in the module (or refer back circularly).
 */
function foreignKeySpec(references: ReferenceSpec): FieldSpec {
  const spec = { ...BASE, references } as Omit<FieldSpec, 'columnType'>
  return Object.defineProperties(spec, {
    columnType: {
      enumerable: true,
      get: (): ColumnType => referencedSpec(references.target, references.column).columnType
    },
    maxLength: {
      enumerable: true,
      get: (): number | undefined =>
        referencedSpec(references.target, references.column).maxLength
    }
  }) as FieldSpec
}

/**
 * Field constructors. The 90% case is pure declaration (DESIGN_PRINCIPLES.md P4):
 * pick a builder, chain modifiers, done.
 */
export const f = {
  int: (): Field<number> => new Field<number>({ ...BASE, columnType: 'int' }),
  /**
   * A 64-bit integer column (`bigint` on both dialects), read and written as a
   * JS `number`. Values must stay within ±`BIGINT_SAFE_MAX` (2^53 - 1); reading
   * a larger value throws a `RangeError` instead of silently losing precision.
   */
  bigint: (): Field<number> => new Field<number>({ ...BASE, columnType: 'bigint' }),
  float: (): Field<number> => new Field<number>({ ...BASE, columnType: 'float' }),
  varchar: (maxLength: number): Field<string> =>
    new Field<string>({ ...BASE, columnType: 'varchar', maxLength }),
  text: (): Field<string> => new Field<string>({ ...BASE, columnType: 'text' }),
  boolean: (): Field<boolean> =>
    new Field<boolean>({ ...BASE, columnType: 'boolean' }),
  datetime: (): Field<Date> =>
    new Field<Date>({ ...BASE, columnType: 'datetime' }),
  date: (): Field<Date> => new Field<Date>({ ...BASE, columnType: 'date' }),
  /**
   * A JSON document column: `jsonb` on Postgres, `JSON` on MySQL. `T` is the
   * row type the model infers (`f.json<CityState>()` reads back as
   * `CityState`); it is a declaration, not a runtime validation. Supports only
   * the `isnull` lookup.
   */
  json: <T = JsonValue>(): Field<T, false, false, undefined, 'json'> =>
    new Field<T, false, false, undefined, 'json'>({ ...BASE, columnType: 'json' }),
  /**
   * A UUID column: native `uuid` on Postgres, `char(36)` on MySQL, as a
   * canonical lowercase string. Chain `.defaultRandom()` for a
   * database-generated value. Supports equality lookups, not string patterns.
   */
  uuid: (): Field<string, false, false, undefined, 'uuid'> =>
    new Field<string, false, false, undefined, 'uuid'>({ ...BASE, columnType: 'uuid' }),
  foreignKey: <
    Target extends ReferenceTarget & { readonly fields: Fields },
    Column extends keyof Target['fields'] & string
  >(
    target: () => Target,
    column: Column,
    options: {
      onDelete?: ReferentialAction
      relationName?: string
      /** Set `false` to skip FOREIGN KEY DDL (required on PlanetScale/Vitess). */
      dbConstraint?: boolean
    } = {}
  ): Field<
    FieldValue<Target['fields'][Column]>,
    false,
    false,
    Target['fields'],
    KindOfField<Target['fields'][Column]>
  > =>
    new Field<
      FieldValue<Target['fields'][Column]>,
      false,
      false,
      Target['fields'],
      KindOfField<Target['fields'][Column]>
    >(
      foreignKeySpec({
        target,
        column,
        onDelete: options.onDelete,
        relationName: options.relationName,
        dbConstraint: options.dbConstraint
      })
    )
} as const
