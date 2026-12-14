// Vercel adapter. Imported via `@tango-ts/adapters/vercel` so Vercel's bundler
// never pulls in the Node HTTP server from the package root. `ws` and
// `@vercel/functions` are optional peers, loaded only when a route accepts a
// WebSocket.
import type { WebSocket as WsSocket } from 'ws'

import { isWebSocketRequest, runWithWebSocketUpgrade, type Logger } from '@tango-ts/http'

import type { WebHandler } from './index.js'
import { wrapWsSocket } from './websocket.js'

export interface VercelFetchHandler {
  fetch: WebHandler
}

/** The shape of `upgradeWebSocket` from `@vercel/functions` (>= 3.10). */
export type VercelUpgradeWebSocket = (
  handler: (ws: WsSocket) => void | Promise<void>
) => Promise<Response>

export interface VercelHandlerOptions {
  /** Where WebSocket errors are reported. Defaults to none. */
  readonly logger?: Logger
  /**
   * The platform upgrade. Defaults to `upgradeWebSocket` from
   * `@vercel/functions`, loaded on the first WebSocket request.
   */
  readonly upgradeWebSocket?: VercelUpgradeWebSocket
}

async function loadVercelUpgrade(): Promise<VercelUpgradeWebSocket> {
  try {
    const mod = await import('@vercel/functions')
    return mod.upgradeWebSocket
  } catch (err) {
    throw new Error(
      'WebSocket routes on Vercel need "@vercel/functions" (>= 3.10) and "ws". Install them in your project: yarn add @vercel/functions ws',
      { cause: err }
    )
  }
}

/**
 * Wrap a Tango project (or any Web handler) in Vercel's `fetch` web-handler
 * export for the Node.js runtime:
 *
 * ```ts
 * // api/index.ts
 * import { vercelHandler } from '@tango-ts/adapters/vercel'
 * import { project } from '../src/project.js'
 *
 * export default vercelHandler(project)
 * ```
 *
 * Pair with a `vercel.json` rewrite that funnels every path into this single
 * function — Tango owns all routing internally. Node runtime only: the ORM's
 * mysql2 driver needs TCP sockets, which the Edge runtime does not provide.
 *
 * WebSocket upgrades (routes that call `acceptWebSocket()`) go through
 * Vercel's `upgradeWebSocket()`, which needs Fluid compute. A connection is
 * pinned to one function instance and closes at the function's max duration.
 */
export function vercelHandler(
  handler: WebHandler,
  options: VercelHandlerOptions = {}
): VercelFetchHandler {
  // Async so synchronous throws become rejections, which the platform reports
  // as a function error instead of an unhandled exception at call time.
  return {
    fetch: async (request) => {
      if (!isWebSocketRequest(request)) {
        return handler(request)
      }
      const { response, onOpen } = await runWithWebSocketUpgrade(request, handler)
      if (onOpen === undefined) {
        return response
      }
      const upgrade = options.upgradeWebSocket ?? (await loadVercelUpgrade())
      return upgrade((ws) => {
        onOpen(wrapWsSocket(ws, options.logger))
      })
    }
  }
}
