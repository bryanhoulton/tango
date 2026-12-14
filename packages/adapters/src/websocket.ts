// Shared by the Node and Vercel adapters: both upgrade connections with the
// `ws` library (Vercel's `upgradeWebSocket()` hands back a `ws` socket too), so
// one wrapper turns it into Tango's runtime-neutral `WebSocketConnection`.
// Type-only import: `ws` is an optional peer dependency loaded on first upgrade.
import type { WebSocket as WsSocket } from 'ws'

import type { Logger, WebSocketConnection, WebSocketMessage } from '@tango-ts/http'

type RawData = WsSocket.RawData

const decoder = new TextDecoder()

function view(part: Buffer): Uint8Array {
  return new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) {
    const total = data.reduce((sum, part) => sum + part.byteLength, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const part of data) {
      out.set(view(part), offset)
      offset += part.byteLength
    }
    return out
  }
  return data instanceof ArrayBuffer ? new Uint8Array(data) : view(data)
}

/** Wrap a `ws` socket. Socket errors are logged; `ws` then emits `close`. */
export function wrapWsSocket(ws: WsSocket, logger?: Logger): WebSocketConnection {
  // An `error` event without a listener would crash the process.
  ws.on('error', (err: Error) => {
    logger?.warn('WebSocket error', { message: err.message })
  })
  return {
    send: (data) => {
      ws.send(data)
    },
    close: (code, reason) => {
      ws.close(code, reason)
    },
    onMessage: (listener: (data: WebSocketMessage) => void) => {
      ws.on('message', (data: RawData, isBinary: boolean) => {
        const bytes = toBytes(data)
        listener(isBinary ? bytes : decoder.decode(bytes))
      })
    },
    onClose: (listener) => {
      ws.on('close', (code: number, reason: Uint8Array) => {
        listener(code, decoder.decode(reason))
      })
    },
    get isOpen() {
      return ws.readyState === ws.OPEN
    }
  }
}

/** Load `ws`'s server class, with an actionable error when it isn't installed. */
export async function loadWebSocketServer(): Promise<typeof import('ws').WebSocketServer> {
  try {
    const mod = await import('ws')
    return mod.WebSocketServer
  } catch (err) {
    throw new Error(
      'WebSocket routes need the "ws" package. Install it in your project: yarn add ws',
      { cause: err }
    )
  }
}
