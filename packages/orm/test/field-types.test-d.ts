import { expectTypeOf, test } from 'vitest'

import { f, model } from '../src/index.js'
import type { InferInsert, InferSelect } from '../src/index.js'

interface CityDoc {
  readonly name: string
  readonly tags: readonly string[]
}

const Account = model('accounts', {
  id: f.uuid().primaryKey()
})

const City = model(
  'cities',
  {
    id: f.uuid().primaryKey().defaultRandom(),
    accountId: f.foreignKey(() => Account, 'id'),
    doc: f.json<CityDoc>(),
    meta: f.json().nullable(),
    version: f.int().default(1),
    seq: f.bigint()
  },
  { uniqueTogether: [['accountId', 'seq']] }
)

test('json fields infer the declared document type', () => {
  expectTypeOf<InferSelect<typeof City.fields>['doc']>().toEqualTypeOf<CityDoc>()
})

test('bigint infers number; uuid infers string, including through a foreign key', () => {
  expectTypeOf<InferSelect<typeof City.fields>['seq']>().toEqualTypeOf<number>()
  expectTypeOf<InferSelect<typeof City.fields>['id']>().toEqualTypeOf<string>()
  expectTypeOf<InferSelect<typeof City.fields>['accountId']>().toEqualTypeOf<string>()
})

test('defaultRandom() makes a uuid primary key optional on insert', () => {
  expectTypeOf<InferInsert<typeof City.fields>>().toHaveProperty('id')
  // Required fields only — no id needed.
  void City.objects.create({ accountId: 'a', doc: { name: 'x', tags: [] }, seq: 1 })
})

test('json fields only support isnull; uuid fields support equality but not patterns', () => {
  City.objects.filter({ meta__isnull: true })
  City.objects.filter({ id: 'a', accountId__in: ['a', 'b'] })
  // @ts-expect-error JSON documents are not compared by SQL lookups.
  City.objects.filter({ doc: { name: 'x', tags: [] } })
  // @ts-expect-error string pattern lookups are not valid on uuid columns.
  City.objects.filter({ id__icontains: 'a' })
  // @ts-expect-error the uuid lookup restriction follows a foreign key to a uuid key.
  City.objects.filter({ accountId__startswith: 'a' })
})

test('QuerySet.update() takes the inferred update shape and returns a row count', () => {
  expectTypeOf(City.objects.filter({ id: 'a', version: 1 }).update({ version: 2 })).toEqualTypeOf<
    Promise<number>
  >()
  // @ts-expect-error wrong value type for version.
  void City.objects.filter({ id: 'a' }).update({ version: 'two' })
  // @ts-expect-error unknown column.
  void City.objects.filter({ id: 'a' }).update({ nope: 1 })
})

test('uniqueTogether only accepts the model\'s field names', () => {
  model('bad', { a: f.int(), b: f.int() }, { uniqueTogether: [['a', 'b']] })
  // @ts-expect-error "c" is not a field of the model.
  model('bad', { a: f.int(), b: f.int() }, { uniqueTogether: [['a', 'c']] })
})

test('defaultRandom() only exists on uuid fields', () => {
  // @ts-expect-error defaultRandom() is uuid-only.
  f.int().defaultRandom()
})
