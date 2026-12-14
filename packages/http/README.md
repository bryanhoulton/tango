# @tango-ts/http

## Responsibility

Runtime-agnostic Web `Request` / `Response` primitives for Tango. This package owns
request context creation, lazy JSON parsing, JSON/detail response helpers, the
middleware pipeline with its production built-ins (CORS, security headers, body-size
limits, request logging), and the `Logger` contract. It does not own routing, view
dispatch, ORM access, or platform adapters.

## What it responds to

- A Web-standard `Request`.
- Route params from the router.

## Functionality

- `RequestContext` with `request`, `params`, `query`, optional `user`, and lazy `json()`.
- `jsonResponse(body, { status, headers })`.
- `detailResponse(detail, status)`.
- `createRequestContext(request, params)`.
- `Middleware` + `applyMiddleware(handler, middleware)` — Web-standard middleware
  composition, outermost-first.
- Built-in middleware: `cors(...)` (including `OPTIONS` preflights), `securityHeaders(...)`,
  `bodyLimit({ maxBytes })`, `requestLog(...)` (structured logs with `x-request-id`).
- `Logger` contract, `consoleLogger()` (JSON lines), `errorFields(err)`.
- WebSocket upgrades for Web handlers: `acceptWebSocket(request, onOpen)` (call
  last, after auth; 426 for plain HTTP, 501 when the adapter cannot upgrade),
  `isWebSocketRequest`, the runtime-neutral `WebSocketConnection`
  (`send`/`close`/`onMessage`/`onClose`/`isOpen`), and
  `runWithWebSocketUpgrade(request, handler)` for adapters.

## Design patterns that matter here

- **Serverless:** only Web platform types; no Express, Node server objects, or mutable
  process state.
- **Lazy parsing:** request JSON is parsed only when a view asks for it.
- **Auth handoff:** view/auth layers may attach `user`; HTTP itself does not decide
  authentication.
- **Small core:** platform adapters should wrap this package, not change it.
- **Upgrades without a 101 Response:** the Fetch API cannot express a protocol
  switch, so `acceptWebSocket` records the open handler in a request-scoped
  `AsyncLocalStorage` slot the adapter opened and returns a marked placeholder.
  The slot survives middleware that rebuilds the response; a middleware that
  answers on its own (403, 429) cancels the upgrade.

## Public contract

Everything exported from `src/index.ts`.

## Testing

- Unit (`test/middleware.test.ts`): middleware composition order, CORS preflight and
  response decoration, security headers, body limits, and request logging.
- Unit (`test/websocket.test.ts`): upgrade detection, 426/501 answers, the slot
  surviving `requestLog`/`securityHeaders`, middleware vetoes, per-request scoping.
- Also covered through `@tango-ts/router` and `@tango-ts/views` tests, including real
  Web `Request` / `Response` integration.
