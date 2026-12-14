---
'@tango-ts/http': minor
'@tango-ts/adapters': minor
'@tango-ts/realtime': minor
---

Realtime over WebSockets. `@tango-ts/http` adds `acceptWebSocket()` so a Web
handler can accept an upgrade after its normal auth; the Node server and
`vercelHandler` perform the upgrade (`ws`, and `upgradeWebSocket()` from
`@vercel/functions` on Vercel; both optional peers). The new
`@tango-ts/realtime` package publishes model change events to a change-feed
table and streams them to authenticated WebSocket clients, with resume
cursors, heartbeats, clean reconnects before Vercel's max duration, and an
optional Postgres LISTEN/NOTIFY wakeup.
