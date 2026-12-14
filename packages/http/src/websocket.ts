// WebSocket upgrades for Web-standard handlers.
//
// A Tango handler only ever returns a `Response`, and the Fetch API has no way
// to express "switch protocols". So a handler that wants a WebSocket calls
// `acceptWebSocket(onOpen)`: it records `onOpen` in the upgrade slot the
// runtime adapter opened for this request and returns a placeholder response.
// The adapter (Node server, Vercel function) then performs the real upgrade on
// its own socket and hands the open connection to `onOpen`.
//
// The slot lives in AsyncLocalStorage, scoped to one request, so it survives
// middleware that rebuilds the response (`securityHeaders`, `requestLog`) and
// never leaks across requests (DESIGN_PRINCIPLES.md P5).
import { AsyncLocalStorage } from 'node:async_hooks'

/** Data received on a socket: text frames arrive as strings. */
export type WebSocketMessage = string | Uint8Array

/**
 * The runtime-neutral surface of an open WebSocket. Adapters wrap their native
 * socket (`ws` on Node and Vercel) in this, so handler code never depends on a
 * particular WebSocket library.
 */
export interface WebSocketConnection {
  send(data: string): void
  close(code?: number, reason?: string): void
  onMessage(listener: (data: WebSocketMessage) => void): void
  onClose(listener: (code: number, reason: string) => void): void
  /** True while frames can still be sent. */
  readonly isOpen: boolean
}

export type WebSocketOpenHandler = (socket: WebSocketConnection) => void

/** One request's upgrade intent, filled in by `acceptWebSocket`. */
export interface WebSocketUpgradeSlot {
  onOpen?: WebSocketOpenHandler
}

const slots = new AsyncLocalStorage<WebSocketUpgradeSlot>()

/** Header that marks the placeholder response returned by `acceptWebSocket`. */
export const WEBSOCKET_UPGRADE_HEADER = 'x-tango-websocket'

/** True when the request asks to upgrade to WebSocket (RFC 6455 §4.1). */
export function isWebSocketRequest(request: Request): boolean {
  const upgrade = request.headers.get('upgrade')
  return request.method === 'GET' && upgrade !== null && upgrade.toLowerCase() === 'websocket'
}

/**
 * Adapters call this around the handler for every request that asks for an
 * upgrade. Returns the handler's response plus the open handler to run once
 * the socket is upgraded — or `undefined` when the handler (or a middleware)
 * answered with an ordinary response, which the adapter must send instead.
 */
export async function runWithWebSocketUpgrade(
  request: Request,
  handler: (request: Request) => Promise<Response> | Response
): Promise<{ response: Response; onOpen?: WebSocketOpenHandler }> {
  const slot: WebSocketUpgradeSlot = {}
  const response = await slots.run(slot, async () => handler(request))
  const accepted =
    slot.onOpen !== undefined && response.headers.get(WEBSOCKET_UPGRADE_HEADER) === 'accept'
  return accepted ? { response, onOpen: slot.onOpen } : { response }
}

/**
 * Accept the current request as a WebSocket. Call it last, after
 * authentication and permission checks: the returned response is a
 * placeholder the adapter replaces with the protocol switch, and `onOpen` runs
 * with the connected socket.
 *
 * Returns a 426 when the request is not an upgrade request, and a 501 when the
 * runtime adapter serving the request cannot upgrade connections.
 */
export function acceptWebSocket(request: Request, onOpen: WebSocketOpenHandler): Response {
  if (!isWebSocketRequest(request)) {
    return new Response(JSON.stringify({ detail: 'Expected a WebSocket upgrade request.' }), {
      status: 426,
      headers: { 'content-type': 'application/json', upgrade: 'websocket', connection: 'Upgrade' }
    })
  }
  const slot = slots.getStore()
  if (slot === undefined) {
    return new Response(
      JSON.stringify({ detail: 'This server cannot accept WebSocket connections.' }),
      { status: 501, headers: { 'content-type': 'application/json' } }
    )
  }
  slot.onOpen = onOpen
  return new Response(null, { status: 200, headers: { [WEBSOCKET_UPGRADE_HEADER]: 'accept' } })
}
