import { WebSocket as WsClient } from 'ws'
import { describe, expect, it } from 'vitest'

import { acceptWebSocket, detailResponse, type WebSocketConnection } from '@tango-ts/http'

import { serve, type WebHandler } from '../src/index.js'
import { vercelHandler, type VercelUpgradeWebSocket } from '../src/vercel.js'

// An echo endpoint guarded by a bearer token, the shape realtime routes take:
// authentication runs on the upgrade request, then the route accepts.
const handler: WebHandler = (request) => {
  const url = new URL(request.url)
  if (url.pathname !== '/ws/') {
    return Response.json({ pathname: url.pathname })
  }
  if (request.headers.get('authorization') !== 'Bearer good') {
    return detailResponse('Invalid token.', 401)
  }
  return acceptWebSocket(request, (socket) => {
    socket.send(JSON.stringify({ type: 'hello' }))
    socket.onMessage((data) => {
      socket.send(typeof data === 'string' ? `echo:${data}` : `bytes:${data.byteLength}`)
    })
  })
}

function nextMessage(ws: WsClient): Promise<string> {
  return new Promise((resolve) => {
    ws.once('message', (data: Buffer) => resolve(data.toString('utf8')))
  })
}

function opened(ws: WsClient): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
}

describe('Node adapter WebSocket upgrades', () => {
  it('upgrades routes that accept, through the normal handler pipeline', async () => {
    const devServer = await serve(handler, { port: 0 })
    try {
      const ws = new WsClient(`${devServer.url.replace('http', 'ws')}/ws/`, {
        headers: { authorization: 'Bearer good' }
      })
      const hello = nextMessage(ws)
      await opened(ws)
      expect(JSON.parse(await hello)).toEqual({ type: 'hello' })
      const echoed = nextMessage(ws)
      ws.send('ping')
      expect(await echoed).toBe('echo:ping')
      const bytes = nextMessage(ws)
      ws.send(new Uint8Array([1, 2, 3]))
      expect(await bytes).toBe('bytes:3')
      ws.close()
    } finally {
      await devServer.close()
    }
  })

  it('answers a declined upgrade with the handler response', async () => {
    const devServer = await serve(handler, { port: 0 })
    try {
      const ws = new WsClient(`${devServer.url.replace('http', 'ws')}/ws/`, {
        headers: { authorization: 'Bearer bad' }
      })
      const status = await new Promise<number | undefined>((resolve) => {
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode))
        ws.once('open', () => resolve(undefined))
      })
      expect(status).toBe(401)
    } finally {
      await devServer.close()
    }
  })

  it('still serves plain HTTP requests', async () => {
    const devServer = await serve(handler, { port: 0 })
    try {
      const response = await fetch(`${devServer.url}/other/`)
      expect(await response.json()).toEqual({ pathname: '/other/' })
    } finally {
      await devServer.close()
    }
  })

  it('closes open sockets with 1001 on shutdown', async () => {
    const devServer = await serve(handler, { port: 0 })
    const ws = new WsClient(`${devServer.url.replace('http', 'ws')}/ws/`, {
      headers: { authorization: 'Bearer good' }
    })
    await opened(ws)
    const closed = new Promise<number>((resolve) => ws.once('close', (code: number) => resolve(code)))
    await devServer.close()
    expect(await closed).toBe(1001)
  })
})

describe('vercelHandler WebSocket upgrades', () => {
  it('hands accepted upgrades to the platform upgrade', async () => {
    const accepted: WebSocketConnection[] = []
    let platformCalls = 0
    // Stands in for @vercel/functions' upgradeWebSocket, which only exists
    // inside the Vercel runtime: it upgrades, then calls back with a `ws` socket.
    const upgradeWebSocket: VercelUpgradeWebSocket = async (onSocket) => {
      platformCalls += 1
      await onSocket(new FakeWs() as unknown as Parameters<typeof onSocket>[0])
      return new Response(null, { status: 204 })
    }
    const vercel = vercelHandler(
      (request) => acceptWebSocket(request, (socket) => accepted.push(socket)),
      { upgradeWebSocket }
    )
    const response = await vercel.fetch(
      new Request('https://todos.vercel.app/ws/', { headers: { upgrade: 'websocket' } })
    )
    expect(response.status).toBe(204)
    expect(platformCalls).toBe(1)
    expect(accepted).toHaveLength(1)
    expect(accepted[0]?.isOpen).toBe(true)
  })

  it('returns the handler response when the route declines the upgrade', async () => {
    let platformCalls = 0
    const vercel = vercelHandler(handler, {
      upgradeWebSocket: () => {
        platformCalls += 1
        return Promise.resolve(new Response(null, { status: 204 }))
      }
    })
    const response = await vercel.fetch(
      new Request('https://todos.vercel.app/ws/', { headers: { upgrade: 'websocket' } })
    )
    expect(response.status).toBe(401)
    expect(platformCalls).toBe(0)
  })
})

// The slice of a `ws` socket the wrapper touches.
class FakeWs {
  readonly OPEN = 1
  readyState = 1
  on(): this {
    return this
  }
  send(): void {}
  close(): void {}
}
