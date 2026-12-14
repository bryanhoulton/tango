import type { Kysely } from 'kysely'
import { WebSocket as WsClient } from 'ws'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestConnection, dropTables, testDatabaseUrl, testDialect } from '../../../test/database.js'

import { serve, type DevServer } from '@tango-ts/adapters'
import { BearerTokenAuthentication, IsAuthenticated } from '@tango-ts/auth'
import { migrateApp } from '@tango-ts/cli'
import type { Logger } from '@tango-ts/http'
import { withConnection, type LooseDatabase } from '@tango-ts/orm'
import { defineRoutes, route } from '@tango-ts/router'
import { defineServer } from '@tango-ts/server'

import { app } from '../src/app.js'
import { databaseFeed, defineRealtime, postgresWakeup, RealtimeEvent, type Realtime } from '../src/index.js'

// Production topology in miniature: two independent "instances" (each its own
// Realtime + server + connection pool) share one database. A socket is pinned
// to the instance that accepted it; a change made through the other instance
// must still reach it, via the database feed.

const silent: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

const auth = new BearerTokenAuthentication<{ id: string }>({
  verifyToken: (token) => (token === 'owner' ? { id: 'owner' } : undefined)
})

let migrationDb: Kysely<LooseDatabase>
const cleanup: (() => Promise<void>)[] = []

beforeAll(async () => {
  migrationDb = createTestConnection()
  await dropTables(migrationDb, [RealtimeEvent.tableName])
  await migrationDb.deleteFrom('tango_migrations').where('name', 'like', 'realtime.%').execute().catch(() => undefined)
  // The shipped migration, exactly as `tango migrate --app .../realtime/dist/app.js` applies it.
  expect(await migrateApp({ app, db: migrationDb })).toEqual(['realtime.0001_initial'])
})

afterAll(async () => {
  for (const fn of cleanup.reverse()) {
    await fn()
  }
  await migrationDb.destroy()
})

interface Instance {
  server: DevServer
  realtime: Realtime
}

async function instance(options: Parameters<typeof defineRealtime>[0] = {}): Promise<Instance> {
  const db = createTestConnection()
  const realtime = defineRealtime({ logger: silent, pollIntervalMs: 100, ...options })
  const todos = realtime.channel<{ id: string; title: string }>('todo', {
    serialize: (row) => ({ id: row.id, title: row.title })
  })
  const routes = defineRoutes([
    route('GET', '/ws/', realtime.socketView({ authentication: [auth], permissions: [IsAuthenticated] })),
    route('PATCH', '/todos/:id/', async (ctx) => {
      const id = ctx.params.id ?? ''
      await todos.updated({ id, title: `updated ${id}` })
      return new Response(null, { status: 204 })
    }),
    route('DELETE', '/todos/:id/', async (ctx) => {
      await todos.deleted(ctx.params.id ?? '')
      return new Response(null, { status: 204 })
    })
  ])
  const server = await serve(defineServer({ routes, database: db }), { port: 0 })
  cleanup.push(async () => {
    await server.close()
    await db.destroy()
  })
  return { server, realtime }
}

function connect(url: string): { ws: WsClient; next(): Promise<Record<string, unknown>> } {
  const ws = new WsClient(url.replace('http', 'ws'), { headers: { authorization: 'Bearer owner' } })
  const buffered: Record<string, unknown>[] = []
  const waiting: ((m: Record<string, unknown>) => void)[] = []
  ws.on('message', (data: Buffer) => {
    const message = JSON.parse(data.toString('utf8')) as Record<string, unknown>
    const waiter = waiting.shift()
    if (waiter === undefined) {
      buffered.push(message)
    } else {
      waiter(message)
    }
  })
  return {
    ws,
    next: () => {
      const message = buffered.shift()
      return message === undefined
        ? new Promise((resolve) => waiting.push(resolve))
        : Promise.resolve(message)
    }
  }
}

describe('databaseFeed', () => {
  it('appends, reads in cursor order, reports bounds, and prunes expired events', async () => {
    const feed = databaseFeed({ retentionMs: 5, pruneEvery: 1 })
    await withConnection(migrationDb, async () => {
      const before = await feed.bounds()
      const first = await databaseFeed().append({
        channel: 'todo',
        action: 'created',
        objectId: 'a',
        data: { title: 'A', tags: ['x'], done: false }
      })
      const second = await databaseFeed().append({ channel: 'todo', action: 'deleted', objectId: 'a', data: null })
      expect(second).toBeGreaterThan(first)
      expect(first).toBeGreaterThan(before.latest)

      const events = await feed.read(first - 1, 10)
      expect(events.map((e) => [e.cursor, e.action, e.objectId])).toEqual([
        [first, 'created', 'a'],
        [second, 'deleted', 'a']
      ])
      expect(events[0]?.data).toEqual({ title: 'A', tags: ['x'], done: false })
      expect(events[0]?.at).toBeInstanceOf(Date)
      expect(await feed.bounds()).toEqual({ latest: second, oldest: before.oldest ?? first })

      // retentionMs 5 + pruneEvery 1: this append prunes everything older.
      await new Promise((resolve) => setTimeout(resolve, 50))
      const third = await feed.append({ channel: 'todo', action: 'updated', objectId: 'b', data: null })
      const bounds = await feed.bounds()
      expect(bounds.latest).toBe(third)
      expect(bounds.oldest).toBeGreaterThan(second)
    })
  })
})

describe('WebSocket fan-out across instances', () => {
  it('delivers a change made on another instance through the feed', async () => {
    const a = await instance()
    const b = await instance()
    const client = connect(`${a.server.url}/ws/`)
    const ready = await client.next()
    expect(ready).toMatchObject({ type: 'ready', resync: false })

    const started = Date.now()
    expect((await fetch(`${b.server.url}/todos/t1/`, { method: 'PATCH' })).status).toBe(204)
    const event = await client.next()
    expect(event).toMatchObject({ type: 'todo.updated', id: 't1', todo: { id: 't1', title: 'updated t1' } })
    expect(Number(event.cursor)).toBeGreaterThan(Number(ready.cursor))
    // One poll interval (100 ms here) plus query time.
    expect(Date.now() - started).toBeLessThan(1000)

    await fetch(`${b.server.url}/todos/t1/`, { method: 'DELETE' })
    expect(await client.next()).toMatchObject({ type: 'todo.deleted', id: 't1' })
    client.ws.close()
  })

  it('catches a reconnecting client up from its cursor', async () => {
    const a = await instance()
    const first = connect(`${a.server.url}/ws/`)
    const ready = await first.next()
    first.ws.close()

    await fetch(`${a.server.url}/todos/m1/`, { method: 'PATCH' })
    await fetch(`${a.server.url}/todos/m2/`, { method: 'PATCH' })

    const resumed = connect(`${a.server.url}/ws/?cursor=${String(ready.cursor)}`)
    expect(await resumed.next()).toMatchObject({ type: 'ready', cursor: ready.cursor, resync: false })
    expect(await resumed.next()).toMatchObject({ id: 'm1' })
    expect(await resumed.next()).toMatchObject({ id: 'm2' })
    resumed.ws.close()
  })
})

// LISTEN/NOTIFY is a documented PostgreSQL-only accelerator (MySQL instances
// poll). LISTEN needs a session, so it always uses the direct server URL —
// on the pgbouncer project NOTIFY goes through the pooler, as in production.
describe.runIf(testDialect() === 'postgres')('postgresWakeup', () => {
  it('wakes other instances immediately instead of waiting for a poll', async () => {
    const listenUrl = process.env.TANGO_TEST_POSTGRES_URL ?? testDatabaseUrl()
    const wakeup = postgresWakeup({ listenUrl, channel: 'tango_realtime_test' })
    // A poll interval far longer than the test: only the wakeup can deliver.
    const a = await instance({ wakeup, pollIntervalMs: 60_000 })
    const b = await instance({ wakeup, pollIntervalMs: 60_000 })
    const client = connect(`${a.server.url}/ws/`)
    expect(await client.next()).toMatchObject({ type: 'ready' })
    // Give the LISTEN connection a moment to subscribe.
    await new Promise((resolve) => setTimeout(resolve, 200))

    const started = Date.now()
    await fetch(`${b.server.url}/todos/w1/`, { method: 'PATCH' })
    expect(await client.next()).toMatchObject({ type: 'todo.updated', id: 'w1' })
    expect(Date.now() - started).toBeLessThan(1000)
    client.ws.close()
  })
})
