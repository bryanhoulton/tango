# Tango

**Django REST Framework, rebuilt in TypeScript, for serverless APIs.**

Tango is the product name. The npm packages currently live under the
`@tango-ts/*` scope, but the framework should be described as Tango unless you are
talking about a specific package.

Tango exists for developers who want the Django + DRF way of building APIs:
declare a model, derive validation and serialization from that model, register a
viewset, and get typed CRUD endpoints without rewriting the same shape in five
places. The core is TypeScript-first, runs on MySQL/PlanetScale or PostgreSQL, and is built around
Web-standard `Request` / `Response` handlers, so the same app runs locally, in a
container, or serverless on Vercel without changes.

Tango is still early. The ORM, migrations, serializers, router, viewsets, auth
primitives, the admin, internal functions, OpenAPI generation, middleware, Node
and Vercel adapters, and CLI scaffolding exist. Caching and more deployment
adapters (Lambda, Cloudflare Workers) are part of the direction, not the current
quickstart surface.

## Start A Project

Create a project with the CLI:

```sh
yarn dlx @tango-ts/cli startproject shop
cd shop
yarn install
```

The generated project is intentionally small:

```txt
shop/
  package.json
  tsconfig.json
  src/
    project.ts
    routes.ts
    apps/
      core/
        app.ts
        models.ts
        serializers.ts
        routes.ts
        functions/
        migrations/
```

Run it locally:

```sh
yarn serve
```

Then check the default health route:

```sh
curl http://127.0.0.1:8000/health/live/
curl http://127.0.0.1:8000/core/health/live/
```

`src/project.ts` is the project entrypoint. It creates a Web handler by combining
the root routes, a list of apps, and the database connection:

```ts
import { addOpenApiRoute } from '@tango-ts/openapi'
import { databaseFromEnv, defineProject } from '@tango-ts/server'

import { app as coreApp } from './apps/core/app.js'
import { routes } from './routes.js'

export const project = defineProject({
  name: 'shop',
  // MySQL or PostgreSQL, picked by TANGO_DATABASE_URL's scheme.
  database: databaseFromEnv({ projectName: 'shop' }),
  routes,
  apps: [coreApp]
})

// Serves the generated OpenAPI 3.1 document at GET /openapi.json.
addOpenApiRoute(project)

export default project
```

Each app declares itself in one object — models, routes, and internal
functions together (`src/apps/core/app.ts`):

```ts
import { defineApp } from '@tango-ts/server'

import { functions } from './functions/index.js'
import { models } from './models.js'
import { routes } from './routes.js'

export const app = defineApp({
  name: 'core', // mounts at /core by default (override with `path`)
  models,
  routes,
  functions,
  migrationsDir: new URL('./migrations', import.meta.url).pathname
})
```

## Key Concepts

**Project:** the root Web handler. It wires database access, root routes, and
nested apps together.

**App:** a focused domain module with models, serializers, routes, and migrations.
The starter project includes a `core` app. Add more apps as the project grows.

**Model:** the single source of truth for persistence and types. Query shapes,
insert shapes, filters, serializers, migrations, and OpenAPI metadata derive from
the model.

**Serializer:** the DRF-style boundary for validation and output. Application code
does not hand-write DTO types for normal model resources.

**Viewset:** the common CRUD behavior for a model resource. A model plus serializer
is enough for list, retrieve, create, patch, and delete routes.

**Router:** explicit route registration over Web-standard requests. There is no
filesystem routing or Express-style request object.

**Functions:** internal serverless functions in each app's `functions/` folder.
Never exposed as API routes — invoked from inside Tango logic with
`fn.invoke(payload)` (awaited, typed result) or `fn.defer(payload)`
(fire-and-forget). Locally they run in-process; on Vercel each invocation runs
as its own function invocation over a signed internal channel
(`TANGO_FUNCTIONS_SECRET`).

**Migrations:** generated from model snapshots and applied at deploy time or during
local setup. They are never run during request handling.

## Build The First Resource

Start with a model in `src/apps/core/models.ts`:

```ts
import { f, model } from '@tango-ts/orm'

export const Post = model('posts', {
  id: f.int().primaryKey().autoIncrement(),
  title: f.varchar(255),
  body: f.text(),
  published: f.boolean().default(false)
})

export const models = [Post] as const
```

Add a serializer in `src/apps/core/serializers.ts`:

```ts
import { modelSerializer } from '@tango-ts/serializers'

import { Post } from './models.js'

export const PostSerializer = modelSerializer(Post, {
  fields: ['id', 'title', 'body', 'published'] as const,
  readOnlyFields: ['id'] as const
})
```

Register a viewset in `src/apps/core/routes.ts`:

```ts
import { defineRoutes, route } from '@tango-ts/router'
import { modelViewSet } from '@tango-ts/views'

import { Post } from './models.js'
import { PostSerializer } from './serializers.js'

export const routes = defineRoutes([
  route('/posts', modelViewSet({ model: Post, serializer: PostSerializer }))
])

export default routes
```

Generate and apply the migration:

```sh
yarn makemigrations
yarn migrate
```

By default, `databaseFromEnv()` reads `TANGO_DATABASE_URL` (`mysql://...` or
`postgres://...`; the scheme picks the database) or `TANGO_DB_HOST`,
`TANGO_DB_PORT`, `TANGO_DB_USER`, `TANGO_DB_PASSWORD`, `TANGO_DB_NAME`, and
`TANGO_DB_DIALECT` (`mysql`, the default, or `postgres`). If `TANGO_DB_NAME` is
not set, the generated project derives a database name from the project name.
Models and migrations are dialect-neutral: the same migration files apply to
either database.

Start the app and try the resource:

```sh
yarn serve
curl http://127.0.0.1:8000/core/posts/
curl -X POST http://127.0.0.1:8000/core/posts/ \
  -H 'content-type: application/json' \
  -d '{"title":"First post","body":"Hello from Tango."}'
```

## Add Another App

Apps keep domains separate without creating another service. From inside a Tango
project:

```sh
yarn tango startapp billing --directory src/apps/billing
```

Then import the new app in `src/project.ts` and add it to `apps`:

```ts
import { app as billingApp } from './apps/billing/app.js'

export const project = defineProject({
  name: 'shop',
  database: databaseFromEnv({ projectName: 'shop' }),
  routes,
  apps: [coreApp, billingApp]
})
```

Each app owns its own migration directory. For now, generated scripts target the
starter `core` app; additional apps should get their own migration scripts or CI
steps.

## Admin

Tango ships a Django-style admin, split in half for serverless: `@tango-ts/admin`
registers JSON endpoints on the project (model metadata, staff-gated auth, CRUD
viewsets), and `@tango-ts/admin-ui` is a prebuilt React SPA served as static
assets. Server code never imports the UI package, so the admin adds no React to
the Vercel function bundle — that separation is enforced in CI by a bundle
trace test.

Register models in `src/project.ts`, the same pattern as `addOpenApiRoute`:

```ts
import { addAdminRoutes, adminModel } from '@tango-ts/admin'

addAdminRoutes(project, {
  models: [
    adminModel(Post, {
      listDisplay: ['id', 'title', 'published'],
      searchFields: ['title'],
      listFilters: ['published']
    })
  ]
})
```

`adminModel(Post)` with no options also works: every field is shown, primary
keys and auto-managed timestamps are read-only, and lists sort by primary key.
Field names are typechecked against the model.

The admin authenticates with the contrib-auth token model and only admits
`isStaff` / `isSuperuser` users. Apply the contrib-auth migrations, then create
the first account:

```sh
yarn tango migrate --app node_modules/@tango-ts/contrib-auth/dist/app.js
yarn tango createsuperuser --email you@example.com
```

Serve the UI by copying the prebuilt assets into your static directory — on
Vercel, make the build command:

```sh
cp -r node_modules/@tango-ts/admin-ui/dist public/admin
```

Static files win over the catch-all rewrite, so `/admin/` is served from the
CDN while `/admin/api/*` is routed to the function. The SPA uses hash routing
and relative asset URLs, so no extra rewrites are needed. Log in at `/admin/`.

What you get: a sidebar of registered models, list views with search
(`searchFields`), filters (`listFilters`), and server-side pagination,
create/edit modals with widgets per column type and per-field validation
errors straight from the serializer, foreign-key pickers that search the
related model, and delete confirmations. Fields declared with
`.choices([...])` render as selects, both as list filters and in forms.

## Deployment

Generated projects deploy two ways out of the box, running the same
`src/project.ts` unchanged:

### Vercel (serverless)

Projects ship `api/index.ts` and `vercel.json` pre-wired — every path is
rewritten into a single Vercel Function and Tango routes internally:

```ts
// api/index.ts (generated for you)
import { vercelHandler } from '@tango-ts/adapters/vercel'
import { project } from '../src/project.js'

export default vercelHandler(project)
```

Deploying is two commands from the project directory:

```sh
vercel env add TANGO_DATABASE_URL   # mysql://...?ssl=true or postgres://...?sslmode=require
vercel deploy
```

Things to know:

- **Node.js runtime only.** The Edge runtime is unsupported until an HTTP
  database driver lands (mysql2 and pg need TCP sockets).
- **PostgreSQL behind PgBouncer works as-is.** Tango sends only unnamed
  statements and keeps no session state, so transaction-mode poolers
  (PlanetScale Postgres, Supabase, Neon's pooler) need no extra settings.
- **Pooling:** on Vercel the connection pool defaults to 1 connection per warm
  instance (tune with `TANGO_DB_POOL_SIZE`). Each warm instance holds its own
  pool, so prefer a database that tolerates many connections (PlanetScale, or
  RDS behind RDS Proxy).
- **PlanetScale (Vitess) rejects FOREIGN KEY constraints.** Declare references
  with `f.foreignKey(() => Target, 'id', { dbConstraint: false })` — joins and
  typing keep working, migrations just skip the constraint DDL (Django's
  `db_constraint=False`).
- **Migrations run in CI, never in Vercel's build** — preview deployments share
  production env vars, and a PR branch must never alter the production schema.
  Run `tango check` on PRs and `tango migrate` on merge to main; the generated
  project README includes a copy-paste GitHub Action.

### Container (long-running Node)

Projects also ship a `Dockerfile`, `.env.example`, and a `start` script for
Railway, Render, Fly.io, ECS, etc. The release pipeline:

1. Build the project with `yarn build`.
2. Run `tango check` in CI to fail when model changes are missing migrations.
3. Run `tango migrate` during deployment, before traffic reaches the new code.
4. Run `tango serve` (the container default command). It reads `HOST`/`PORT`
   from the environment, drains in-flight requests on `SIGTERM`, and closes the
   database pool on shutdown.

Database settings come from `TANGO_DB_*` variables or a single
`TANGO_DATABASE_URL` (`mysql://user:pass@host:3306/db?ssl=true` or
`postgres://user:pass@host:5432/db?sslmode=require`). TLS is enabled with
`TANGO_DB_SSL=true` (or `sslmode` in a Postgres URL). When `NODE_ENV=production`, missing database
configuration fails at startup instead of falling back to development defaults.

Production middleware (request logging with request IDs, security headers,
CORS, body-size limits) is configured declaratively on the project:

```ts
import { cors, defineProject, requestLog, securityHeaders } from '@tango-ts/server'

export const project = defineProject({
  // ...
  middleware: [requestLog(), securityHeaders(), cors({ origins: ['https://app.example.com'] })]
})
```

The important constraint is that Tango apps are Web handlers and migrations are
deploy-time commands. Request handling should stay stateless and should not run
schema changes.

## Working On Tango Itself

This repository is the Tango monorepo. Package-level READMEs explain each package
in more detail. Useful root commands:

```sh
yarn build
yarn typecheck
yarn lint
yarn test
yarn db:up            # MySQL, PostgreSQL, and PgBouncer (docker-compose.yml)
yarn test:integration # every integration suite, once per database
```

Integration suites are parameterized over the supported databases (see
[`test/README.md`](./test/README.md)): `yarn test:integration --project postgres`
runs one database (`mysql`, `postgres`, or `pgbouncer`).

Read [`DESIGN_PRINCIPLES.md`](./DESIGN_PRINCIPLES.md) before contributing. It is
the project constitution: strict types, no `any`, serverless-first behavior,
declarative APIs, and tests that overlap real production paths.
