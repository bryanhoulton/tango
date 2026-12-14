import { WebSocket as WsClient } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'

import { serve, type DevServer } from '@tango-ts/adapters'
import { IsAuthenticated, BearerTokenAuthentication } from '@tango-ts/auth'
import type { Logger } from '@tango-ts/http'
import { COMPILE_ONLY } from '@tango-ts/orm'
import { defineRoutes, route } from '@tango-ts/router'
import { defineServer } from '@tango-ts/server'

import {
  defineRealtime,
  eventMessage,
  Hub,
  type ChangeEvent,
  type ChangeInput,
  type FeedBounds,
  type RealtimeFeed
} from '../src/index.js'

const silent: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

/**
 * A feed backend held in memory, for the hub and socket logic only. The real
 * `databaseFeed()` is covered against every database in
 * realtime.integration.test.ts.
 */
function memoryFeed(): RealtimeFeed & { events: ChangeEvent[] } {
  const events: ChangeEvent[] = []
  let next = 1
  return {
    events,
    append(change: ChangeInput) {
      const cursor = next++
      events.push({ ...change, cursor, at: new Date('2026-12-14T00:00:00Z') })
      return Promise.resolve(cursor)
    },
    read(after: number, limit: number) {
      return Promise.resolve(events.filter((e) => e.cursor > after).slice(0, limit))
    },
    bounds(): Promise<FeedBounds> {
      return Promise.resolve({ latest: events.at(-1)?.cursor ?? 0, oldest: events[0]?.cursor })
    }
  }
}

function event(cursor: number): ChangeEvent {
  return {
    cursor,
    channel: 'todo',
    action: 'updated',
    objectId: String(cursor),
    data: null,
    at: new Date(0)
  }
}

describe('eventMessage', () => {
  it('puts the object under the channel name and the cursor as a string', () => {
    const at = new Date('2026-12-14T02:48:03Z')
    expect(
      eventMessage({ cursor: 42, channel: 'todo', action: 'updated', objectId: 'a1', data: { title: 'x' }, at })
    ).toEqual({ type: 'todo.updated', id: 'a1', todo: { title: 'x' }, cursor: '42', at: '2026-12-14T02:48:03.000Z' })
    expect(
      eventMessage({ cursor: 43, channel: 'todo', action: 'deleted', objectId: 'a1', data: null, at })
    ).toEqual({ type: 'todo.deleted', id: 'a1', cursor: '43', at: '2026-12-14T02:48:03.000Z' })
  })
})

describe('Hub.contiguous', () => {
  const hub = new Hub({ feed: memoryFeed(), pollIntervalMs: 1000, gapWaitMs: 500, batchSize: 10, logger: silent })

  it('delivers everything when cursors are consecutive', () => {
    expect(hub.contiguous(0, [event(1), event(2), event(3)], 0).map((e) => e.cursor)).toEqual([1, 2, 3])
  })

  it('holds events behind a hole that may still commit, then skips it', () => {
    const events = [event(11), event(13), event(14)]
    expect(hub.contiguous(10, events, 1000).map((e) => e.cursor)).toEqual([11])
    expect(hub.contiguous(11, events.slice(1), 1200).map((e) => e.cursor)).toEqual([])
    expect(hub.contiguous(11, events.slice(1), 1600).map((e) => e.cursor)).toEqual([13, 14])
  })

  it('delivers late commits that fill the hole in time', () => {
    expect(hub.contiguous(20, [event(22)], 0)).toEqual([])
    expect(hub.contiguous(20, [event(21), event(22)], 100).map((e) => e.cursor)).toEqual([21, 22])
  })
})

describe('Hub wake', () => {
  it('re-polls until a publish made inside a transaction becomes visible', async () => {
    const feed = memoryFeed()
    const hidden: ChangeEvent[] = []
    // Reads cannot see the event until "commit", like a row inserted in atomic().
    const uncommitted: RealtimeFeed = {
      ...feed,
      read: async (after, limit) => (await feed.read(after, limit)).filter((e) => !hidden.includes(e))
    }
    const hub = new Hub({ feed: uncommitted, pollIntervalMs: 5000, gapWaitMs: 500, batchSize: 10, logger: silent })
    const received: number[] = []
    const subscriber = { cursor: 0, deliver: (events: readonly ChangeEvent[]) => received.push(...events.map((e) => e.cursor)) }
    hub.add(subscriber, COMPILE_ONLY)
    const cursor = await feed.append({ channel: 'todo', action: 'created', objectId: 'a', data: null })
    hidden.push(...feed.events)
    hub.wake(cursor)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(received).toEqual([])
    hidden.length = 0 // commit
    const started = Date.now()
    while (received.length === 0 && Date.now() - started < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(received).toEqual([cursor])
    // Far sooner than the 5 s poll interval.
    expect(Date.now() - started).toBeLessThan(500)
    hub.remove(subscriber)
  })
})

// --- Sockets end to end over the Node adapter --------------------------------

const auth = new BearerTokenAuthentication<{ id: string; name: string }>({
  verifyToken: (token) => (token === 'owner' ? { id: 'u1', name: 'owner' } : undefined)
})

interface Running {
  server: DevServer
  realtime: ReturnType<typeof defineRealtime>
  feed: ReturnType<typeof memoryFeed>
}

let running: Running | undefined

afterEach(async () => {
  await running?.server.close()
  running = undefined
})

async function start(options: Parameters<typeof defineRealtime>[0] = {}): Promise<Running> {
  const feed = memoryFeed()
  const realtime = defineRealtime({ feed, logger: silent, pollIntervalMs: 20, ...options })
  const todos = realtime.channel<{ id: string; title: string }>('todo', {
    serialize: (row) => ({ id: row.id, title: row.title })
  })
  const routes = defineRoutes([
    route(
      'GET',
      '/ws/',
      realtime.socketView({
        authentication: [auth],
        permissions: [IsAuthenticated],
        filter: (e) => e.objectId !== 'secret'
      })
    ),
    route('POST', '/todos/:id/', async (ctx) => {
      const id = ctx.params.id ?? ''
      await todos.updated({ id, title: `title ${id}` })
      return new Response(null, { status: 204 })
    })
  ])
  const server = await serve(defineServer({ routes, database: COMPILE_ONLY }), { port: 0 })
  running = { server, realtime, feed }
  return running
}

/** A socket client that buffers messages so none are missed between awaits. */
function connect(url: string, token = 'owner'): { ws: WsClient; next(): Promise<Record<string, unknown>> } {
  const ws = new WsClient(url.replace('http', 'ws'), { headers: { authorization: `Bearer ${token}` } })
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

describe('socketView', () => {
  it('rejects the upgrade without valid credentials', async () => {
    const { server } = await start()
    const ws = new WsClient(`${server.url.replace('http', 'ws')}/ws/`, {
      headers: { authorization: 'Bearer nope' }
    })
    const status = await new Promise<number | undefined>((resolve) => {
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode))
      ws.once('open', () => resolve(undefined))
    })
    expect(status).toBe(401)
  })

  it('answers plain HTTP with 426', async () => {
    const { server } = await start()
    const response = await fetch(`${server.url}/ws/`, { headers: { authorization: 'Bearer owner' } })
    expect(response.status).toBe(426)
  })

  it('streams changes made by other requests, filtered per user', async () => {
    const { server, realtime } = await start()
    const client = connect(`${server.url}/ws/`)
    expect(await client.next()).toEqual({ type: 'ready', cursor: '0', resync: false })
    expect(realtime.connections).toBe(1)

    await fetch(`${server.url}/todos/secret/`, { method: 'POST' })
    await fetch(`${server.url}/todos/a1/`, { method: 'POST' })
    expect(await client.next()).toMatchObject({
      type: 'todo.updated',
      id: 'a1',
      todo: { id: 'a1', title: 'title a1' },
      cursor: '2'
    })
    client.ws.close()
  })

  it('resumes from a cursor, and asks for a resync when it cannot', async () => {
    const { server, feed } = await start()
    for (const id of ['a', 'b', 'c']) {
      await fetch(`${server.url}/todos/${id}/`, { method: 'POST' })
    }
    const resumed = connect(`${server.url}/ws/?cursor=1`)
    expect(await resumed.next()).toEqual({ type: 'ready', cursor: '1', resync: false })
    expect(await resumed.next()).toMatchObject({ id: 'b', cursor: '2' })
    expect(await resumed.next()).toMatchObject({ id: 'c', cursor: '3' })
    resumed.ws.close()

    feed.events.splice(0, 2) // retention pruned cursors 1 and 2
    const stale = connect(`${server.url}/ws/?cursor=1`)
    expect(await stale.next()).toEqual({ type: 'ready', cursor: '3', resync: true })
    stale.ws.close()

    const future = connect(`${server.url}/ws/?cursor=99`)
    expect(await future.next()).toEqual({ type: 'ready', cursor: '3', resync: true })
    future.ws.close()
  })

  it('rejects a malformed cursor', async () => {
    const { server } = await start()
    const ws = new WsClient(`${server.url.replace('http', 'ws')}/ws/?cursor=abc`, {
      headers: { authorization: 'Bearer owner' }
    })
    const status = await new Promise<number | undefined>((resolve) => {
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode))
      ws.once('open', () => resolve(undefined))
    })
    expect(status).toBe(400)
  })

  it('sends heartbeats, answers pings, and closes for a clean reconnect', async () => {
    const { server, realtime } = await start({ heartbeatMs: 30, maxConnectionMs: 120 })
    const client = connect(`${server.url}/ws/`)
    const closed = new Promise<number>((resolve) => client.ws.once('close', (code: number) => resolve(code)))
    expect(await client.next()).toMatchObject({ type: 'ready' })
    client.ws.send(JSON.stringify({ type: 'ping' }))
    const seen = new Set<unknown>()
    while (!seen.has('reconnect')) {
      seen.add((await client.next()).type)
    }
    expect([...seen]).toEqual(expect.arrayContaining(['pong', 'heartbeat', 'reconnect']))
    expect(await closed).toBe(1001)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(realtime.connections).toBe(0)
  })

  it('rejects invalid channel names', () => {
    const realtime = defineRealtime({ feed: memoryFeed(), logger: silent })
    expect(() => realtime.channel('Todo', { serialize: () => ({}) })).toThrow(/Invalid realtime channel/)
    expect(() => realtime.channel('type', { serialize: () => ({}) })).toThrow(/Invalid realtime channel/)
  })

  it('publishes what the serializer returns as plain JSON', async () => {
    // REST serializers often return interfaces and Dates; both must work.
    interface Snapshot {
      id: string
      due: Date
      note?: string
    }
    const feed = memoryFeed()
    const realtime = defineRealtime({ feed, logger: silent })
    const channel = realtime.channel<{ id: string }>('todo', {
      serialize: (row): Snapshot => ({ id: row.id, due: new Date('2026-12-31T00:00:00Z'), note: undefined })
    })
    await channel.created({ id: 'a' })
    await channel.deleted('a')
    expect(feed.events.map((e) => [e.action, e.objectId, e.data])).toEqual([
      ['created', 'a', { id: 'a', due: '2026-12-31T00:00:00.000Z' }],
      ['deleted', 'a', null]
    ])
  })
})
