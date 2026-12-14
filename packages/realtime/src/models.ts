import { f, model, type InferSelect } from '@tango-ts/orm'

/**
 * The change feed: one row per published change, in commit order of `id`.
 * `id` doubles as the resume cursor clients send back after a reconnect.
 * Rows are pruned after the feed's retention window, so the table stays small.
 */
export const RealtimeEvent = model('tango_realtime_events', {
  id: f.bigint().primaryKey().autoIncrement(),
  /** Resource name, e.g. `todo`. Events go out as `<channel>.<action>`. */
  channel: f.varchar(64),
  action: f.varchar(16).choices(['created', 'updated', 'deleted']),
  objectId: f.varchar(128),
  /** The serialized object (null for deletes). */
  data: f.json().nullable(),
  createdAt: f.datetime().autoNowAdd()
})

export type RealtimeEventRow = InferSelect<typeof RealtimeEvent.fields>

export const models = [RealtimeEvent] as const
