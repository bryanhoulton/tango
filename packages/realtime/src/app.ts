import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineApp } from '@tango-ts/orm'

import { models } from './models.js'

/**
 * The realtime app as consumed by the Tango CLI. Its one table is the change
 * feed; the migrations ship inside the installed package:
 *
 * ```sh
 * tango migrate --app node_modules/@tango-ts/realtime/dist/app.js
 * ```
 */
export const app = defineApp({
  name: 'realtime',
  models,
  migrationsDir: join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')
})

export default app
