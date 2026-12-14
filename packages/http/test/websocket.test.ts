import { describe, expect, it } from 'vitest'

import {
  acceptWebSocket,
  applyMiddleware,
  isWebSocketRequest,
  requestLog,
  runWithWebSocketUpgrade,
  securityHeaders,
  type Logger,
  type WebSocketOpenHandler
} from '../src/index.js'

const silent: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

function upgradeRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://example.test/ws/', {
    headers: { upgrade: 'websocket', connection: 'Upgrade', ...headers }
  })
}

const onOpen: WebSocketOpenHandler = () => undefined

describe('isWebSocketRequest', () => {
  it('recognizes GET requests asking to upgrade, case-insensitively', () => {
    expect(isWebSocketRequest(upgradeRequest())).toBe(true)
    expect(isWebSocketRequest(upgradeRequest({ upgrade: 'WebSocket' }))).toBe(true)
    expect(isWebSocketRequest(new Request('https://example.test/ws/'))).toBe(false)
    expect(
      isWebSocketRequest(
        new Request('https://example.test/ws/', { method: 'POST', headers: { upgrade: 'websocket' } })
      )
    ).toBe(false)
  })
})

describe('acceptWebSocket', () => {
  it('answers 426 Upgrade Required to plain HTTP requests', async () => {
    const response = acceptWebSocket(new Request('https://example.test/ws/'), onOpen)
    expect(response.status).toBe(426)
    expect(response.headers.get('upgrade')).toBe('websocket')
    expect(await response.json()).toEqual({ detail: 'Expected a WebSocket upgrade request.' })
  })

  it('answers 501 when no adapter opened an upgrade slot', () => {
    expect(acceptWebSocket(upgradeRequest(), onOpen).status).toBe(501)
  })
})

describe('runWithWebSocketUpgrade', () => {
  it('returns the open handler the route accepted with', async () => {
    const result = await runWithWebSocketUpgrade(upgradeRequest(), (request) =>
      acceptWebSocket(request, onOpen)
    )
    expect(result.onOpen).toBe(onOpen)
  })

  it('survives middleware that rebuilds the response', async () => {
    const handler = applyMiddleware((request) => acceptWebSocket(request, onOpen), [
      requestLog({ logger: silent }),
      securityHeaders()
    ])
    const result = await runWithWebSocketUpgrade(upgradeRequest(), handler)
    expect(result.onOpen).toBe(onOpen)
  })

  it('does not upgrade when middleware answers instead of the route', async () => {
    const denyAll = applyMiddleware((request) => acceptWebSocket(request, onOpen), [
      async (request, next) => {
        await next(request)
        return new Response(null, { status: 403 })
      }
    ])
    const result = await runWithWebSocketUpgrade(upgradeRequest(), denyAll)
    expect(result.onOpen).toBeUndefined()
    expect(result.response.status).toBe(403)
  })

  it('passes ordinary responses through for routes that never accept', async () => {
    const result = await runWithWebSocketUpgrade(upgradeRequest(), () =>
      Response.json({ detail: 'nope' }, { status: 401 })
    )
    expect(result.onOpen).toBeUndefined()
    expect(result.response.status).toBe(401)
  })

  it('scopes the slot to one request', async () => {
    const [first, second] = await Promise.all([
      runWithWebSocketUpgrade(upgradeRequest(), async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return acceptWebSocket(request, onOpen)
      }),
      runWithWebSocketUpgrade(upgradeRequest(), () => new Response('plain'))
    ])
    expect(first.onOpen).toBe(onOpen)
    expect(second.onOpen).toBeUndefined()
  })
})
