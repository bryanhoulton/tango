# @tango-ts/realtime

## Responsibility

Realtime change events: publish "this object was created / updated / deleted"
from wherever the change happens, and push it to every connected WebSocket
client within about a second, whichever serverless instance or process made
the change. It owns the change feed (a table in the project's database), the
per-instance fan-out to open sockets, and the authenticated WebSocket route
handler. It does not own the WebSocket upgrade itself (`@tango-ts/http`'s
`acceptWebSocket` plus the runtime adapters do that), and it does not hook ORM
writes implicitly: Django-style signals are deferred (DESIGN_PRINCIPLES.md §1),
so changes are published explicitly through a channel.

## What it responds to

- `channel.created(row)` / `updated(row)` / `deleted(rowOrId)` calls (or
  `realtime.publish(change)`) on the request that made the change.
- WebSocket upgrade requests routed to `realtime.socketView(...)`, with the
  app's own authentication classes and permissions, and an optional resume
  cursor (`?cursor=` or `Last-Event-ID`).

## Functionality

- `defineRealtime({ feed, wakeup, pollIntervalMs, heartbeatMs, maxConnectionMs, gapWaitMs, batchSize, logger })`.
- `realtime.channel<Row>(name, { serialize })`: typed publishing; the payload
  is `serialize(row)` (reuse the REST serializer).
- `realtime.socketView({ authentication, permissions, filter })`: an
  `apiView`-style route handler. Unauthenticated or forbidden upgrades get the
  usual 401/403 JSON (no socket); plain HTTP gets 426.
- Wire protocol (one JSON object per text frame):
  - `{"type":"ready","cursor":"41","resync":false}` first. `resync: true`
    means the requested cursor is older than retention (or ahead of the
    feed): refetch the full list, then continue.
  - `{"type":"todo.created"|"todo.updated","id":"…","todo":{…},"cursor":"42","at":"…"}`
  - `{"type":"todo.deleted","id":"…","cursor":"43","at":"…"}`
  - `{"type":"heartbeat","cursor":"43"}` every `heartbeatMs` (25 s).
  - `{"type":"reconnect","cursor":"43"}` then close 1001 after
    `maxConnectionMs` (280 s, under Vercel's 300 s function cap). Reconnect
    with `?cursor=` to continue with nothing missed.
  - Client `{"type":"ping"}` is answered with `{"type":"pong"}`.
- `databaseFeed({ retentionMs, pruneEvery })`: the default feed, the
  `tango_realtime_events` table (MySQL and PostgreSQL, works through
  PgBouncer). Pruned deterministically every `pruneEvery` appends.
- `postgresWakeup({ listenUrl, channel })`: optional `LISTEN`/`NOTIFY` fast
  path. `listenUrl` must be a direct (session) connection, not PgBouncer.
- `app` (from `@tango-ts/realtime/app`): the migrations, applied with
  `tango migrate --app node_modules/@tango-ts/realtime/dist/app.js`.

## Design patterns that matter here

- **The database is the bus.** WebSockets are pinned to one instance, and
  serverless instances cannot talk to each other. Every change is appended to
  the feed table; every instance with open sockets polls it (one indexed
  `id > cursor` query per interval, shared by all sockets on that instance).
  No new service, account or credential.
- **Feed first, wakeups optional.** A wakeup only shortens the wait; a lost
  wakeup costs at most one poll interval. Publishing inside `atomic()` makes
  the event commit or roll back with the change (a transactional outbox).
- **Gap-safe cursors.** Auto-increment ids can commit out of order. The hub
  holds events behind a hole for `gapWaitMs`, then skips the hole (a
  rollback), so a resume cursor never jumps past an event that later commits.
- **Per-instance state is explicit.** The open sockets and the poll timer live
  on the `defineRealtime()` object, not in module scope, and only while
  sockets are open: an instance with no subscribers runs no timers and holds
  no extra connections (P5).
- **Bounded connections.** Sockets close themselves before the platform's max
  duration; reconnecting re-runs authentication, so revoked tokens lose access
  within `maxConnectionMs`.

## Public contract

Everything exported from `src/index.ts`, plus `app` from `src/app.ts`
(`@tango-ts/realtime/app`). The wire protocol above is part of the contract.

## Testing

- Unit (`test/realtime.test.ts`): message shape, hole handling, transactional
  re-polling, and sockets end to end over the real Node adapter with `ws`
  clients (auth, 426, filtering, resume/resync, heartbeat/ping/reconnect),
  using an in-memory feed backend.
- Integration (`test/realtime.integration.test.ts`, every database): the
  shipped migration, `databaseFeed` append/read/bounds/prune, fan-out between
  two independent server instances sharing one database, resume from a
  cursor, and (PostgreSQL only, a documented dialect difference)
  `postgresWakeup` delivering with polling effectively disabled.
- Package (`test/exports.package.ts`): `.` and `./app` resolve from the built
  artifact, and the migrations ship with it.
