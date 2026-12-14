import { getConnection, type JsonValue } from '@tango-ts/orm'

import { RealtimeEvent, type RealtimeEventRow } from './models.js'

export type ChangeAction = 'created' | 'updated' | 'deleted'

/** A change to publish. */
export interface ChangeInput {
  readonly channel: string
  readonly action: ChangeAction
  readonly objectId: string
  readonly data: JsonValue | null
}

/** A published change, as read back from the feed. */
export interface ChangeEvent extends ChangeInput {
  /** Position in the feed; strictly increasing. Clients resume from it. */
  readonly cursor: number
  readonly at: Date
}

export interface FeedBounds {
  /** The newest cursor, or 0 when the feed is empty. */
  readonly latest: number
  /** The oldest retained cursor, or undefined when the feed is empty. */
  readonly oldest: number | undefined
}

/**
 * Where changes are stored and read back. Every method runs inside a Tango
 * connection scope (`withConnection`): `append` on the publishing request's
 * connection — so inside `atomic()` the event commits or rolls back with the
 * change itself — and `read`/`bounds` on the connection the socket captured.
 */
export interface RealtimeFeed {
  append(change: ChangeInput): Promise<number>
  /** Events with a cursor greater than `after`, ascending, at most `limit`. */
  read(after: number, limit: number): Promise<ChangeEvent[]>
  bounds(): Promise<FeedBounds>
}

export interface DatabaseFeedOptions {
  /** How long events are kept for resuming clients. Defaults to 24 hours. */
  readonly retentionMs?: number
  /** Prune expired events once every this many appends. Defaults to 100. */
  readonly pruneEvery?: number
}

function toEvent(row: RealtimeEventRow): ChangeEvent {
  return {
    cursor: row.id,
    channel: row.channel,
    action: row.action,
    objectId: row.objectId,
    data: row.data,
    at: row.createdAt
  }
}

function numberOrUndefined(value: unknown): number | undefined {
  if (value === null || value === undefined) {
    return undefined
  }
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

/**
 * The default feed: the `tango_realtime_events` table in the project's own
 * database. Works on MySQL and PostgreSQL, through PgBouncer, and across any
 * number of serverless instances — it needs nothing but the database you
 * already have. Apply its migration with
 * `tango migrate --app node_modules/@tango-ts/realtime/dist/app.js`.
 */
export function databaseFeed(options: DatabaseFeedOptions = {}): RealtimeFeed {
  const retentionMs = options.retentionMs ?? 24 * 60 * 60 * 1000
  const pruneEvery = options.pruneEvery ?? 100
  return {
    async append(change) {
      const row = await RealtimeEvent.objects.create({
        channel: change.channel,
        action: change.action,
        objectId: change.objectId,
        data: change.data
      })
      // Deterministic, stateless pruning: no timers, no per-instance counters.
      if (pruneEvery > 0 && row.id % pruneEvery === 0) {
        await getConnection()
          .deleteFrom(RealtimeEvent.tableName)
          .where('createdAt', '<', new Date(Date.now() - retentionMs))
          // Never the row just written: MySQL DATETIME keeps whole seconds, so a fresh row's
          // createdAt can already look older than a short retention. Emptying the table would also
          // reset bounds().latest to 0 and make the next cursor look like a hole.
          .where('id', '<', row.id)
          .execute()
      }
      return row.id
    },
    async read(after, limit) {
      const rows = await RealtimeEvent.objects
        .filter({ id__gt: after })
        .orderBy('id')
        .limit(limit)
        .fetch()
      return rows.map(toEvent)
    },
    async bounds() {
      const row = await getConnection()
        .selectFrom(RealtimeEvent.tableName)
        .select((eb) => [eb.fn.max('id').as('latest'), eb.fn.min('id').as('oldest')])
        .executeTakeFirst()
      return {
        latest: numberOrUndefined(row?.latest) ?? 0,
        oldest: numberOrUndefined(row?.oldest)
      }
    }
  }
}
