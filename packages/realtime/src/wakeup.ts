import { sql } from 'kysely'
import { Client } from 'pg'

import type { Logger } from '@tango-ts/http'
import { databaseConfigFromEnv, dialectOf, getConnection } from '@tango-ts/orm'

/**
 * An optional fast path on top of the feed. Instances poll the feed on an
 * interval; a wakeup lets the publishing instance nudge every listening
 * instance to poll right away, so cross-instance latency drops from "up to one
 * poll interval" to a few milliseconds. The feed stays the source of truth: a
 * lost wakeup only means the next regular poll delivers the event.
 */
export interface RealtimeWakeup {
  /** Runs on the publishing request's connection, right after the append. */
  notify(cursor: number): Promise<void>
  /**
   * Start listening while this instance has open sockets. Call `wake` when
   * another instance published. Resolves to a function that stops listening.
   */
  listen(wake: () => void, logger: Logger): Promise<() => Promise<void>>
}

export interface PostgresWakeupOptions {
  /**
   * A **direct** (session-mode) Postgres URL for the listening connection.
   * `LISTEN` holds session state, which transaction-mode poolers such as
   * PgBouncer do not support, so this must bypass the pooler (on PlanetScale
   * Postgres: port 5432, not 6432). `NOTIFY` itself goes through the regular
   * pooled connection.
   */
  readonly listenUrl: string
  /** The NOTIFY channel. Defaults to `tango_realtime`. */
  readonly channel?: string
}

const CHANNEL_NAME = /^[a-z_][a-z0-9_]{0,62}$/

/**
 * Postgres `LISTEN`/`NOTIFY` wakeups. Each instance with open sockets holds one
 * extra direct connection while it has subscribers; publishing costs one
 * `pg_notify()` on the request's pooled connection (delivered at commit).
 * On MySQL `notify` is a no-op and instances fall back to polling.
 */
export function postgresWakeup(options: PostgresWakeupOptions): RealtimeWakeup {
  const channel = options.channel ?? 'tango_realtime'
  if (!CHANNEL_NAME.test(channel)) {
    throw new Error(`Invalid NOTIFY channel name "${channel}".`)
  }
  const config = databaseConfigFromEnv({}, { TANGO_DATABASE_URL: options.listenUrl })
  if (config.dialect !== 'postgres') {
    throw new Error('postgresWakeup needs a postgres:// listenUrl.')
  }
  return {
    async notify(cursor) {
      const db = getConnection()
      if (dialectOf(db) !== 'postgres') {
        return
      }
      await sql`select pg_notify(${channel}, ${String(cursor)})`.execute(db)
    },
    async listen(wake, logger) {
      const client = new Client({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        ...(config.ssl === undefined
          ? {}
          : { ssl: { rejectUnauthorized: config.ssl.rejectUnauthorized } })
      })
      client.on('notification', (message) => {
        if (message.channel === channel) {
          wake()
        }
      })
      // Polling keeps delivering if this connection drops; log, don't crash.
      client.on('error', (err) => {
        logger.warn('Realtime LISTEN connection failed; falling back to polling', {
          message: err.message
        })
      })
      await client.connect()
      // The channel name was validated above; LISTEN takes no bind parameters.
      await client.query(`listen ${channel}`)
      return async () => {
        await client.end().catch(() => undefined)
      }
    }
  }
}
