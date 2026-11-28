// End-to-end PostgreSQL smoke suite: the shipped contrib-auth migration applied
// to a real Postgres through the CLI's migrate path, the live schema read back
// by introspection, and the ORM (create via RETURNING, ILIKE lookups, update,
// count, atomic) running against it. The broader integration suites are
// parameterized over both dialects in a follow-up; this proves the Postgres
// path end to end in the meantime. Never skips: a missing Postgres fails loudly.
import { sql, type Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ensureDatabase, migrateApp } from '@tango-ts/cli'
import { buildSnapshot, introspectSchema } from '@tango-ts/migrations'
import {
  atomic,
  createConnection,
  databaseConfigFromEnv,
  dialectOf,
  withConnection,
  type LooseDatabase
} from '@tango-ts/orm'

import { app } from '../src/app.js'
import { createUser, User } from '../src/index.js'

const config = databaseConfigFromEnv(
  {},
  {
    TANGO_DATABASE_URL:
      process.env.TANGO_TEST_POSTGRES_URL ??
      'postgres://postgres:tango@127.0.0.1:5433/tango_test'
  }
)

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

describe('PostgreSQL end to end', () => {
  it('connects with the Postgres dialect', () => {
    expect(config.dialect).toBe('postgres')
    expect(dialectOf(db)).toBe('postgres')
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

  it('creates rows via RETURNING with defaults, booleans, and timestamps', async () => {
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
