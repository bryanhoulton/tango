import type { Kysely } from 'kysely'

import { apiView, type ApiViewHandler, type AuthPipelineOptions } from '@tango-ts/auth'
import {
  acceptWebSocket,
  consoleLogger,
  detailResponse,
  type Logger,
  type WebSocketConnection
} from '@tango-ts/http'
import { getConnection, type JsonValue, type LooseDatabase } from '@tango-ts/orm'

import { databaseFeed, type ChangeEvent, type ChangeInput, type RealtimeFeed } from './feed.js'
import { Hub, type Subscriber } from './hub.js'
import type { RealtimeWakeup } from './wakeup.js'

export interface RealtimeOptions {
  /** Where changes are stored. Defaults to `databaseFeed()` (your own database). */
  readonly feed?: RealtimeFeed
  /** Optional cross-instance fast path, e.g. `postgresWakeup(...)`. */
  readonly wakeup?: RealtimeWakeup
  /** How often an instance with open sockets polls the feed. Defaults to 1000 ms. */
  readonly pollIntervalMs?: number
  /** Heartbeat message interval, so clients can spot a dead link. Defaults to 25 s. */
  readonly heartbeatMs?: number
  /**
   * Close each socket (after a `reconnect` message) once it has been open this
   * long; 0 disables. The default, 280 s, stays under the 300 s max duration
   * of a Vercel Function on every plan, so clients get a clean close and
   * resume instead of being cut off. Reconnecting also re-runs authentication,
   * so a revoked token loses access within this window.
   */
  readonly maxConnectionMs?: number
  /** See `HubOptions.gapWaitMs`. Defaults to 1000 ms. */
  readonly gapWaitMs?: number
  /** Events read per poll. Defaults to 200. */
  readonly batchSize?: number
  readonly logger?: Logger
}

export interface ChannelOptions<Row> {
  /**
   * The JSON clients receive for a created/updated object — typically the
   * same function your REST responses use, so both carry the same shape.
   */
  readonly serialize: (row: Row) => object
}

/** Typed publishing for one resource: `todo.created`, `todo.updated`, `todo.deleted`. */
export interface RealtimeChannel<Row> {
  readonly name: string
  created(row: Row): Promise<number>
  updated(row: Row): Promise<number>
  deleted(rowOrId: Row | string | number): Promise<number>
}

export interface SocketViewOptions<User> extends AuthPipelineOptions<User> {
  /** Per-user visibility. Events it rejects are not sent to that socket. */
  readonly filter?: (event: ChangeEvent, user: User | undefined) => boolean
}

export interface Realtime {
  /** Append a change to the feed and wake listeners. Returns its cursor. */
  publish(change: ChangeInput): Promise<number>
  channel<Row extends { readonly id: string | number }>(
    name: string,
    options: ChannelOptions<Row>
  ): RealtimeChannel<Row>
  /**
   * A route handler that authenticates like `apiView` and then accepts the
   * request as a WebSocket streaming the feed. Resume with `?cursor=<cursor>`
   * (or a `Last-Event-ID` header).
   */
  socketView<User>(options: SocketViewOptions<User>): ApiViewHandler
  /** Sockets currently open on this instance. */
  readonly connections: number
}

/** The JSON message for one event, as sent on the socket. */
export function eventMessage(event: ChangeEvent): Record<string, JsonValue> {
  return {
    type: `${event.channel}.${event.action}`,
    id: event.objectId,
    ...(event.action === 'deleted' ? {} : { [event.channel]: event.data }),
    cursor: String(event.cursor),
    at: event.at.toISOString()
  }
}

/** A plain-JSON copy (drops `undefined`, turns Dates into ISO strings). */
function toJson(value: object): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const CHANNEL = /^[a-z][a-z0-9_]{0,63}$/
const RESERVED = new Set(['type', 'id', 'cursor', 'at'])

function assertChannel(name: string): void {
  if (!CHANNEL.test(name) || RESERVED.has(name)) {
    throw new Error(
      `Invalid realtime channel "${name}": use lowercase letters, digits and _, not one of ${[...RESERVED].join(', ')}.`
    )
  }
}

function parseCursor(raw: string | null): number | undefined | 'invalid' {
  if (raw === null || raw.length === 0) {
    return undefined
  }
  if (!/^\d{1,15}$/.test(raw)) {
    return 'invalid'
  }
  return Number(raw)
}

function isPing(data: unknown): boolean {
  if (typeof data !== 'string' || data.length > 256) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(data)
    return typeof parsed === 'object' && parsed !== null && 'type' in parsed && parsed.type === 'ping'
  } catch {
    return false
  }
}

function rootConnection(): Kysely<LooseDatabase> {
  const db = getConnection()
  if (db.isTransaction) {
    throw new Error('socketView must not run inside atomic().')
  }
  return db
}

/**
 * Realtime change events for a project. Publish changes from wherever they
 * happen (`channel.updated(row)`), and mount `socketView()` as a route: every
 * connected client receives every change within about a second, whichever
 * instance or process made it.
 *
 * ```ts
 * export const realtime = defineRealtime()
 * export const todoEvents = realtime.channel('todo', { serialize: todoJson })
 * // routes.ts
 * route('GET', '/ws/', realtime.socketView({ authentication: [auth], permissions: [IsAuthenticated] }))
 * ```
 */
export function defineRealtime(options: RealtimeOptions = {}): Realtime {
  const feed = options.feed ?? databaseFeed()
  const logger = options.logger ?? consoleLogger()
  const heartbeatMs = options.heartbeatMs ?? 25_000
  const maxConnectionMs = options.maxConnectionMs ?? 280_000
  const hub = new Hub({
    feed,
    wakeup: options.wakeup,
    pollIntervalMs: options.pollIntervalMs ?? 1000,
    gapWaitMs: options.gapWaitMs ?? 1000,
    batchSize: options.batchSize ?? 200,
    logger
  })

  async function publish(change: ChangeInput): Promise<number> {
    assertChannel(change.channel)
    const cursor = await feed.append(change)
    await options.wakeup?.notify(cursor)
    // Sockets on this instance get it right away; other instances on their
    // next poll (or immediately, with a wakeup).
    hub.wake(cursor)
    return cursor
  }

  function open<User>(
    socket: WebSocketConnection,
    session: {
      readonly db: Kysely<LooseDatabase>
      readonly start: number
      readonly resync: boolean
      readonly user: User | undefined
      readonly filter?: (event: ChangeEvent, user: User | undefined) => boolean
    }
  ): void {
    const send = (message: Record<string, JsonValue>): void => {
      if (socket.isOpen) {
        socket.send(JSON.stringify(message))
      }
    }
    const subscriber: Subscriber = {
      cursor: session.start,
      deliver: (events) => {
        for (const event of events) {
          if (session.filter === undefined || session.filter(event, session.user)) {
            send(eventMessage(event))
          }
        }
      }
    }
    const heartbeat = setInterval(() => {
      send({ type: 'heartbeat', cursor: String(subscriber.cursor) })
    }, heartbeatMs)
    const expiry =
      maxConnectionMs > 0
        ? setTimeout(() => {
            send({ type: 'reconnect', cursor: String(subscriber.cursor) })
            socket.close(1001, 'reconnect')
          }, maxConnectionMs)
        : undefined
    socket.onMessage((data) => {
      if (isPing(data)) {
        send({ type: 'pong' })
      }
    })
    socket.onClose(() => {
      clearInterval(heartbeat)
      if (expiry !== undefined) {
        clearTimeout(expiry)
      }
      hub.remove(subscriber)
    })
    send({ type: 'ready', cursor: String(session.start), resync: session.resync })
    hub.add(subscriber, session.db)
  }

  return {
    publish,
    channel<Row extends { readonly id: string | number }>(
      name: string,
      channelOptions: ChannelOptions<Row>
    ): RealtimeChannel<Row> {
      assertChannel(name)
      const objectId = (rowOrId: Row | string | number): string =>
        typeof rowOrId === 'object' ? String(rowOrId.id) : String(rowOrId)
      return {
        name,
        created: (row) =>
          publish({ channel: name, action: 'created', objectId: objectId(row), data: toJson(channelOptions.serialize(row)) }),
        updated: (row) =>
          publish({ channel: name, action: 'updated', objectId: objectId(row), data: toJson(channelOptions.serialize(row)) }),
        deleted: (rowOrId) =>
          publish({ channel: name, action: 'deleted', objectId: objectId(rowOrId), data: null })
      }
    },
    socketView<User>(viewOptions: SocketViewOptions<User>): ApiViewHandler {
      return apiView<User>(viewOptions, async (ctx) => {
        const requested = parseCursor(
          ctx.query.get('cursor') ?? ctx.request.headers.get('last-event-id')
        )
        if (requested === 'invalid') {
          return detailResponse('cursor must be a non-negative integer.', 400)
        }
        // Resolve the starting point before accepting, so a missing table or
        // an unreachable database is an HTTP error, not a dead socket.
        const db = rootConnection()
        const { latest, oldest } = await feed.bounds()
        let start = latest
        let resync = false
        if (requested !== undefined) {
          // Ahead of the feed (database reset) or behind what is retained:
          // the client cannot be caught up from the feed and must refetch.
          const pruned = oldest === undefined ? requested < latest : requested < oldest - 1
          if (requested > latest || pruned) {
            resync = true
          } else {
            start = requested
          }
        }
        return acceptWebSocket(ctx.request, (socket) => {
          open(socket, { db, start, resync, user: ctx.user, filter: viewOptions.filter })
        })
      })
    },
    get connections() {
      return hub.size
    }
  }
}
