import { addOpenApiRoute } from '@tango-ts/openapi'
import {
  databaseFromEnv,
  defineProject,
  requestLog,
  securityHeaders
} from '@tango-ts/server'

import { app as coreApp } from './apps/core/app.js'
import { routes } from './routes.js'

export const project = defineProject({
  name: '__PROJECT_NAME__',
  // MySQL or PostgreSQL, chosen by TANGO_DATABASE_URL's scheme (mysql:// or
  // postgres://) or TANGO_DB_DIALECT.
  database: databaseFromEnv({ projectName: '__PROJECT_NAME__' }),
  // Outermost-first. Add cors({ origins: [...] }) here when a browser app
  // calls this API from another origin.
  middleware: [requestLog(), securityHeaders()],
  routes,
  apps: [coreApp]
})

// Serves the generated schema at GET /openapi.json.
addOpenApiRoute(project)

export default project
