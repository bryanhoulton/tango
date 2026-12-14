import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

describe('published realtime package', () => {
  it('resolves the runtime entry and the ./app subpath from the built artifact', async () => {
    // No vitest alias here: this resolves through package.json "exports" → dist.
    const realtime = await import('@tango-ts/realtime')
    expect(typeof realtime.defineRealtime).toBe('function')
    const { app } = await import('@tango-ts/realtime/app')
    expect(app.name).toBe('realtime')
    // `tango migrate --app node_modules/@tango-ts/realtime/dist/app.js` reads these.
    const dir = app.migrationsDir ?? ''
    expect(existsSync(join(dir, '0001_initial.ts'))).toBe(true)
  })
})
