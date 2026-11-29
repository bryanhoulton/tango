// A versioned-document store — one JSON document per row, saved with an
// optimistic version check, an append-only log unique on (cityId, seq), and a
// bigint outbox — exercising f.json, f.bigint, f.uuid().defaultRandom(),
// uniqueTogether, and QuerySet.update() row counts on every database project
// (test/database.ts). Tables come from the migrations renderer, so the DDL for
// the new column types is covered too.
import { buildSnapshot, introspectSchema } from '@tango-ts/migrations'
import { sql, type Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTables, createTestConnection, dropTables, testDialect } from '../../../test/database.js'
import { atomic, f, model, withConnection, type LooseDatabase } from '../src/index.js'

interface CityDoc {
  readonly name: string
  readonly buildings: readonly { readonly kind: string; readonly level: number }[]
  readonly tags: readonly string[]
}

interface SimEvent {
  readonly type: string
  readonly amount?: number
}

const Account = model('kw_accounts', {
  id: f.uuid().primaryKey(),
  displayName: f.text().nullable(),
  createdAt: f.datetime().autoNowAdd()
})

const City = model('kw_cities', {
  id: f.uuid().primaryKey().defaultRandom(),
  accountId: f.foreignKey(() => Account, 'id').unique(),
  doc: f.json<CityDoc>(),
  version: f.int().default(1),
  createdAt: f.datetime().autoNowAdd(),
  updatedAt: f.datetime().autoNow()
})

const CityLog = model(
  'kw_city_log',
  {
    id: f.bigint().primaryKey().autoIncrement(),
    cityId: f.foreignKey(() => City, 'id', { onDelete: 'cascade' }),
    seq: f.bigint(),
    command: f.json<{ readonly type: string }>(),
    events: f.json<readonly SimEvent[]>(),
    appliedAt: f.datetime()
  },
  { uniqueTogether: [['cityId', 'seq']] }
)

const Outbox = model('kw_outbox', {
  id: f.bigint().primaryKey().autoIncrement(),
  cityId: f.foreignKey(() => City, 'id').nullable(),
  type: f.text(),
  payload: f.json(),
  createdAt: f.datetime().autoNowAdd(),
  deliveredAt: f.datetime().nullable()
})

const MODELS = [Account, City, CityLog, Outbox]
const TABLES = ['kw_outbox', 'kw_city_log', 'kw_cities', 'kw_accounts']
const ACCOUNT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const initialDoc: CityDoc = {
  name: 'Harbor',
  buildings: [{ kind: 'farm', level: 1 }],
  tags: ['coastal', 'new']
}

let db: Kysely<LooseDatabase>

beforeAll(async () => {
  db = createTestConnection()
  await createTables(db, testDialect(), MODELS)
})

afterAll(async () => {
  if (db !== undefined) {
    await dropTables(db, TABLES)
    await db.destroy()
  }
})

class VersionConflict extends Error {}

/** The store's save: bump the version only if nobody else did first. */
async function save(
  cityId: string,
  expectedVersion: number,
  doc: CityDoc,
  seq: number,
  events: readonly SimEvent[]
): Promise<void> {
  await atomic(async () => {
    const updated = await City.objects
      .filter({ id: cityId, version: expectedVersion })
      .update({ doc, version: expectedVersion + 1 })
    if (updated === 0) {
      throw new VersionConflict(cityId)
    }
    await CityLog.objects.create({
      cityId,
      seq,
      command: { type: 'build' },
      events,
      appliedAt: new Date()
    })
    for (const event of events) {
      await Outbox.objects.create({ cityId, type: event.type, payload: event })
    }
  })
}

describe(`versioned JSON documents on ${testDialect()}`, () => {
  let cityId = ''

  it('creates rows with a client uuid and a database-generated uuid', async () => {
    await withConnection(db, async () => {
      const account = await Account.objects.create({ id: ACCOUNT_ID })
      expect(account.id).toBe(ACCOUNT_ID)

      const city = await City.objects.create({ accountId: ACCOUNT_ID, doc: initialDoc })
      expect(city.id).toMatch(UUID)
      expect(city.version).toBe(1)
      cityId = city.id
    })
  })

  it('round-trips a JSON document, typed as the model declares', async () => {
    await withConnection(db, async () => {
      const city = await City.objects.get({ accountId: ACCOUNT_ID })
      const doc: CityDoc = city.doc
      expect(doc).toEqual(initialDoc)
    })
  })

  it('saves with an optimistic version check: QuerySet.update() returns matched rows', async () => {
    await withConnection(db, async () => {
      const next: CityDoc = { ...initialDoc, buildings: [{ kind: 'farm', level: 2 }] }
      await save(cityId, 1, next, 1, [{ type: 'built', amount: 2 }, { type: 'taxed' }])

      const city = await City.objects.get({ id: cityId })
      expect(city.version).toBe(2)
      expect(city.doc).toEqual(next)

      // A stale writer matches no row, so the whole save rolls back.
      await expect(save(cityId, 1, initialDoc, 2, [{ type: 'stale' }])).rejects.toBeInstanceOf(
        VersionConflict
      )
      expect((await City.objects.get({ id: cityId })).version).toBe(2)
      expect(await CityLog.objects.filter({ cityId, seq: 2 }).count()).toBe(0)
      expect(await Outbox.objects.filter({ type: 'stale' }).count()).toBe(0)
    })
  })

  it('counts matched rows even when the values do not change (Django semantics)', async () => {
    await withConnection(db, async () => {
      expect(await City.objects.filter({ id: cityId }).update({ version: 2 })).toBe(1)
      expect(
        await City.objects.filter({ id: '00000000-0000-4000-8000-000000000000' }).update({
          version: 9
        })
      ).toBe(0)
    })
  })

  it('refreshes autoNow fields on QuerySet.update()', async () => {
    await withConnection(db, async () => {
      const past = new Date('2020-01-01T00:00:00Z')
      await City.objects.filter({ id: cityId }).update({ updatedAt: past })
      expect((await City.objects.get({ id: cityId })).updatedAt.getTime()).toBe(past.getTime())

      await City.objects.filter({ id: cityId }).update({ version: 3 })
      const city = await City.objects.get({ id: cityId })
      expect(city.updatedAt.getTime()).toBeGreaterThan(past.getTime())
    })
  })

  it('stores a top-level JSON array, not a SQL array', async () => {
    await withConnection(db, async () => {
      const entry = await CityLog.objects.get({ cityId, seq: 1 })
      expect(entry.events).toEqual([{ type: 'built', amount: 2 }, { type: 'taxed' }])
      expect(entry.command).toEqual({ type: 'build' })
    })
  })

  it('enforces uniqueTogether on (cityId, seq)', async () => {
    await withConnection(db, async () => {
      const duplicate = CityLog.objects.create({
        cityId,
        seq: 1,
        command: { type: 'dup' },
        events: [],
        appliedAt: new Date()
      })
      await expect(duplicate).rejects.toThrow()
    })
  })

  it('reads bigint as an exact number and refuses values past 2^53', async () => {
    await withConnection(db, async () => {
      const big = 2 ** 40 + 7
      await CityLog.objects.create({
        cityId,
        seq: big,
        command: { type: 'big' },
        events: [],
        appliedAt: new Date()
      })
      const entry = await CityLog.objects.get({ cityId, seq: big })
      expect(entry.seq).toBe(big)
      expect(typeof entry.id).toBe('number')

      await sql`update ${sql.table('kw_city_log')} set ${sql.ref('seq')} = 9007199254740993 where ${sql.ref('seq')} = ${big}`.execute(
        db
      )
      await expect(CityLog.objects.filter({ cityId }).fetch()).rejects.toThrow(RangeError)
    })
  })

  it('filters uuid and nullable columns, and marks outbox rows delivered in bulk', async () => {
    await withConnection(db, async () => {
      expect(await Outbox.objects.filter({ cityId, deliveredAt__isnull: true }).count()).toBe(2)
      expect(await City.objects.filter({ id__in: [cityId] }).count()).toBe(1)

      const delivered = await Outbox.objects
        .filter({ deliveredAt__isnull: true })
        .update({ deliveredAt: new Date() })
      expect(delivered).toBe(2)
      expect(await Outbox.objects.filter({ deliveredAt__isnull: true }).count()).toBe(0)
    })
  })

  it('refuses updates it cannot express as one statement', async () => {
    await withConnection(db, async () => {
      await expect(
        Outbox.objects.filter({ city__version: 3 }).update({ type: 'x' })
      ).rejects.toThrow(/related models/)
      await expect(Outbox.objects.all().limit(1).update({ type: 'x' })).rejects.toThrow(
        /limit\(\) or offset\(\)/
      )
    })
  })

  it('introspects the new column types and the composite unique back to the models', async () => {
    const live = await introspectSchema(db)
    const target = buildSnapshot(MODELS)
    for (const table of TABLES) {
      const liveTable = live.tables[table]
      const targetTable = target.tables[table]
      expect(liveTable?.uniques.map((cols) => [...cols].sort())).toEqual(
        targetTable?.uniques.map((cols) => [...cols].sort())
      )
      for (const [name, column] of Object.entries(targetTable?.columns ?? {})) {
        expect(liveTable?.columns[name], `${table}.${name}`).toMatchObject({
          type: column.type,
          nullable: column.nullable,
          autoIncrement: column.autoIncrement
        })
      }
    }
    expect(target.tables['kw_city_log']?.columns['cityId']?.type).toBe('uuid')
    expect(target.tables['kw_city_log']?.uniques).toContainEqual(['cityId', 'seq'])
  })
})
