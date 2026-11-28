// End-to-end round trip on each supported database: `tango migrate`'s
// database creation + the shipped contrib-auth migration, the live schema read
// back by introspection and compared to the models, and the ORM (create,
// case-(in)sensitive lookups, update, count, atomic) on top. Runs once per
// database project (test/database.ts). Never skips: a missing DB fails loudly.
import { sql, type Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ensureDatabase, migrateApp } from '@tango-ts/cli'
import { buildSnapshot, introspectSchema } from '@tango-ts/migrations'
import { atomic, createConnection, dialectOf, withConnection, type LooseDatabase } from '@tango-ts/orm'

import { testDatabaseConfig } from '../../../test/database.js'

import { app } from '../src/app.js'
import { createUser, User } from '../src/index.js'

const config = testDatabaseConfig()

let db: Kysely<LooseDatabase>

async function reset(): Promise<void> {
  await sql`drop table if exists auth_tokens`.execute(db)
  await sql`drop table if exists auth_users`.execute(db)
  await sql`drop table if exists tango_migrations`.execute(db)
}

beforeAll(async () => {
  await ensureDatabase(config)
  db = createConnection(config)
  await reset()
})

afterAll(async () => {
  if (db !== undefined) {
    await reset()
    await db.destroy()
  }
})

describe(`${config.dialect} end to end`, () => {
  it('connects with the configured dialect', () => {
    expect(dialectOf(db)).toBe(config.dialect)
  })

  it('applies the shipped contrib-auth migration, idempotently', async () => {
    expect(await migrateApp({ app, db })).toEqual(['auth.0001_initial'])
    expect(await migrateApp({ app, db })).toEqual([])
  })

  it('introspects to the same schema the models describe', async () => {
    const live = await introspectSchema(db)
    const target = buildSnapshot(app.models)
    for (const name of ['auth_users', 'auth_tokens']) {
      const liveTable = live.tables[name]
      const targetTable = target.tables[name]
      expect(liveTable?.primaryKey).toEqual(targetTable?.primaryKey)
      expect(liveTable?.uniques).toEqual(targetTable?.uniques)
      for (const [columnName, column] of Object.entries(targetTable?.columns ?? {})) {
        expect(liveTable?.columns[columnName], `${name}.${columnName}`).toMatchObject({
          type: column.type,
          nullable: column.nullable,
          autoIncrement: column.autoIncrement,
          primaryKey: column.primaryKey,
          ...(column.maxLength === undefined ? {} : { maxLength: column.maxLength })
        })
      }
    }
  })

  it('creates rows with defaults, booleans, and timestamps', async () => {
    await withConnection(db, async () => {
      const user = await createUser({ email: 'Ada@Example.com', password: 'pw-123456' })
      expect(user.id).toBeTypeOf('number')
      expect(user.isActive).toBe(true)
      expect(user.isStaff).toBe(false)
      expect(user.firstName).toBe('')
      expect(user.dateJoined).toBeInstanceOf(Date)
    })
  })

  it('runs case-insensitive and case-sensitive lookups with Django semantics', async () => {
    await withConnection(db, async () => {
      expect(await User.objects.filter({ email__icontains: 'ada@example' }).count()).toBe(1)
      expect(await User.objects.filter({ email__contains: 'ada@example' }).count()).toBe(0)
      expect(await User.objects.filter({ email__startswith: 'Ada' }).count()).toBe(1)
    })
  })

  it('updates rows and returns the refreshed row', async () => {
    await withConnection(db, async () => {
      const user = await User.objects.get({ email: 'Ada@Example.com' })
      const updated = await User.objects.update({ id: user.id }, { firstName: 'Ada' })
      expect(updated.firstName).toBe('Ada')
    })
  })

  it('rolls back atomic() blocks', async () => {
    await withConnection(db, async () => {
      await expect(
        atomic(async () => {
          await createUser({ email: 'rollback@example.com', password: 'pw-123456' })
          throw new Error('boom')
        })
      ).rejects.toThrow('boom')
      expect(await User.objects.filter({ email: 'rollback@example.com' }).count()).toBe(0)
    })
  })
})
