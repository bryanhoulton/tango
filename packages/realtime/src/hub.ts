import type { Kysely } from 'kysely'

import type { Logger } from '@tango-ts/http'
import { withConnection, type LooseDatabase } from '@tango-ts/orm'

import type { ChangeEvent, RealtimeFeed } from './feed.js'
import type { RealtimeWakeup } from './wakeup.js'

/** One open socket's view of the feed. */
export interface Subscriber {
  /** The last cursor this subscriber has seen; advanced by the hub. */
  cursor: number
  deliver(events: readonly ChangeEvent[]): void
}

export interface HubOptions {
  readonly feed: RealtimeFeed
  readonly wakeup?: RealtimeWakeup
  readonly pollIntervalMs: number
  /**
   * How long a hole in the cursor sequence may hold back later events. A hole
   * is either a transaction that has taken its id but not committed yet (wait
   * for it) or a rolled-back insert (skip it once this passes).
   */
  readonly gapWaitMs: number
  readonly batchSize: number
  readonly logger: Logger
}

/**
 * The per-instance fan-out. A WebSocket is pinned to the instance that
 * accepted it, so every instance with open sockets polls the shared feed and
 * pushes new events to its own sockets. This is the one piece of per-instance
 * state realtime needs — the open sockets themselves — and it lives on the
 * `defineRealtime()` object, not in module scope. Nothing runs while an
 * instance has no subscribers: the poller and any wakeup listener start with
 * the first socket and stop with the last.
 */
export class Hub {
  private readonly subscribers = new Set<Subscriber>()
  private db: Kysely<LooseDatabase> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private polling = false
  private pollAgain = false
  private stopListening: Promise<(() => Promise<void>) | undefined> | undefined
  /** First time each hole (keyed by the cursor before it) was seen. */
  private readonly holes = new Map<number, number>()
  /** Highest cursor delivered, and the highest published on this instance. */
  private delivered = 0
  private awaited = 0
  private retryDelayMs = 0

  constructor(private readonly options: HubOptions) {}

  get size(): number {
    return this.subscribers.size
  }

  add(subscriber: Subscriber, db: Kysely<LooseDatabase>): void {
    this.db = db
    this.subscribers.add(subscriber)
    if (this.subscribers.size === 1) {
      this.startListening()
      this.schedule(this.options.pollIntervalMs)
    }
  }

  remove(subscriber: Subscriber): void {
    if (!this.subscribers.delete(subscriber) || this.subscribers.size > 0) {
      return
    }
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.holes.clear()
    this.awaited = 0
    const stopping = this.stopListening
    this.stopListening = undefined
    void stopping?.then((stop) => stop?.())
  }

  /**
   * Poll now: a wakeup from another instance, or a publish on this one. A
   * local publish passes its cursor; when it was made inside `atomic()` it is
   * not visible until commit, so the hub re-polls on a short backoff until the
   * cursor shows up (or the backoff reaches the poll interval — a rollback).
   */
  wake(cursor?: number): void {
    if (this.subscribers.size === 0) {
      return
    }
    if (cursor !== undefined && cursor > this.awaited) {
      this.awaited = cursor
      this.retryDelayMs = 0
    }
    if (this.polling) {
      this.pollAgain = true
      return
    }
    this.schedule(0)
  }

  private startListening(): void {
    const { wakeup, logger } = this.options
    if (wakeup === undefined) {
      return
    }
    this.stopListening = wakeup.listen(() => this.wake(), logger).catch((err: unknown) => {
      logger.warn('Realtime wakeup listener failed to start; polling only', {
        message: err instanceof Error ? err.message : String(err)
      })
      return undefined
    })
  }

  private schedule(delayMs: number): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.poll()
    }, delayMs)
    // Open sockets keep a Node process alive; the poll timer alone must not.
    this.timer.unref?.()
  }

  private async poll(): Promise<void> {
    const db = this.db
    if (this.subscribers.size === 0 || db === undefined) {
      return
    }
    this.polling = true
    let full = false
    try {
      let after = Number.POSITIVE_INFINITY
      for (const subscriber of this.subscribers) {
        after = Math.min(after, subscriber.cursor)
      }
      const { feed, batchSize } = this.options
      const events = await withConnection(db, () => feed.read(after, batchSize))
      const ready = this.contiguous(after, events, Date.now())
      full = events.length === batchSize && ready.length === events.length
      const last = ready[ready.length - 1]
      if (last !== undefined) {
        this.delivered = Math.max(this.delivered, last.cursor)
        this.fanOut(ready)
      }
    } catch (err) {
      this.options.logger.error('Realtime poll failed', {
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      this.polling = false
    }
    if (this.subscribers.size > 0) {
      const again = full || this.pollAgain
      this.pollAgain = false
      this.schedule(again ? 0 : this.nextDelay())
    }
  }

  private nextDelay(): number {
    const interval = this.options.pollIntervalMs
    if (this.awaited <= this.delivered) {
      return interval
    }
    this.retryDelayMs = this.retryDelayMs === 0 ? 10 : this.retryDelayMs * 2
    if (this.retryDelayMs >= interval) {
      this.awaited = 0
      return interval
    }
    return this.retryDelayMs
  }

  /**
   * The prefix of `events` that can be delivered without skipping a cursor
   * that may still commit. Holes older than `gapWaitMs` are skipped.
   */
  contiguous(after: number, events: readonly ChangeEvent[], now: number): ChangeEvent[] {
    const ready: ChangeEvent[] = []
    let previous = after
    for (const event of events) {
      if (event.cursor !== previous + 1) {
        const firstSeen = this.holes.get(previous) ?? now
        this.holes.set(previous, firstSeen)
        if (now - firstSeen < this.options.gapWaitMs) {
          break
        }
      }
      ready.push(event)
      previous = event.cursor
    }
    for (const key of this.holes.keys()) {
      if (key < previous) {
        this.holes.delete(key)
      }
    }
    return ready
  }

  private fanOut(events: readonly ChangeEvent[]): void {
    const last = events[events.length - 1]
    if (last === undefined) {
      return
    }
    for (const subscriber of this.subscribers) {
      const fresh = events.filter((event) => event.cursor > subscriber.cursor)
      if (subscriber.cursor < last.cursor) {
        subscriber.cursor = last.cursor
      }
      if (fresh.length > 0) {
        try {
          subscriber.deliver(fresh)
        } catch (err) {
          this.options.logger.warn('Realtime delivery failed', {
            message: err instanceof Error ? err.message : String(err)
          })
        }
      }
    }
  }
}
