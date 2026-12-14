# @tango-ts/orm

## 0.11.0

## 0.10.0

### Minor Changes

- 5ed99ab: New field types, multi-column uniques, and Django's `QuerySet.update()`, on MySQL and PostgreSQL.

  - **`f.json<T>()`:**
    - `jsonb` on Postgres, `JSON` on MySQL.
    - The inferred row type is `T`.
    - Values are serialized by the ORM.
    - `isnull`-only lookups.
  - **`f.bigint()`:**
    - Inferred as `number`.
    - Reads past ±2^53 − 1 (`BIGINT_SAFE_MAX`) throw `RangeError` on both dialects instead of rounding.
  - **`f.uuid()`:**
    - `uuid` on Postgres, `char(36)` on MySQL.
    - `.defaultRandom()` uses the database-generated default (`gen_random_uuid()` / `uuid()`).
    - Equality-only lookups.
  - **Foreign keys** take their column type from the column they reference, so a FK to a uuid key is a uuid column.
  - **Multi-column unique constraints:** `model(name, fields, { uniqueTogether: [['cityId', 'seq']] })`, Django's `unique_together`.
  - **`QuerySet.update(values)`** returns the number of matched rows (Django's semantics), for bulk updates and optimistic concurrency. `Manager.update(lookups, data)` still returns the refreshed row.
  - **Other packages:** serializers, views, OpenAPI and the admin handle the new types. The admin shows JSON fields read-only.

- ed41a18: PostgreSQL support alongside MySQL.

  - **Connection:**
    - `databaseConfigFromEnv()`, `createConnection()` and `createPostgresConnection()` (backed by `pg`) in `@tango-ts/orm`.
    - `databaseFromEnv()` in `@tango-ts/server`.
    - The dialect comes from the `TANGO_DATABASE_URL` / `DATABASE_URL` scheme (`mysql://`, `postgres://`, `postgresql://`), `TANGO_DB_DIALECT`, or an explicit `dialect` option.
    - `mysqlFromEnv()` / `mysqlConfigFromEnv()` are unchanged.
    - Generated projects now use `databaseFromEnv()`.
  - **ORM:**
    - Lookups are dialect-correct (`ILIKE` on Postgres; plain `LIKE` for the case-sensitive lookups).
    - `create()` uses `RETURNING`.
    - `autoNow` columns are refreshed on update.
    - `int8` is parsed to a safe JS number.
    - `QuerySet.compile(dialect?)` and `dialectOf(db)` are new.
    - Queries work through PgBouncer in transaction mode.
  - **Migrations:**
    - `renderOperation(s)(ops, dialect?)` render Postgres DDL: identity columns, `timestamptz`, native `boolean` and `double precision`.
    - `introspectSchema` reads Postgres.
    - The executor runs each Postgres migration in a transaction (`Migration.atomic: false` opts out).
    - Snapshots stay dialect-neutral, so existing migration files apply to either database.
  - **CLI:**
    - `tango migrate` and `createsuperuser` work on Postgres.
    - `ensureDatabase()` and `databaseConnectionOptionsFromEnv()` are new.

  MySQL output is unchanged.

## 0.9.0

### Minor Changes

- DX fixes from the latest feedback round:

  - **snake_case FK relation names**: `tag_id`/`customer_id` columns now expose the
    logical relation name (`tag`, `customer`) for filters, `selectRelated`, and
    nested serializer keys — matching the existing `tagId` -> `tag` behavior.
  - **Null FKs render as `null`**: a nullable FK with no row now inflates and
    serializes as `null` instead of an object whose columns are all null. The
    relation is typed `| null` end-to-end (ORM rows, serializer output, OpenAPI
    schemas emit `type: ['object', 'null']`).
  - **Typed `ctx.user`**: `RequestContext<User>`, `Authentication<User>`, and the
    pipeline thread the authenticated user's type into `apiView` handlers,
    viewset actions, `queryset`, `objectPermission`, and permission predicates.
    `authTokenAuthentication()` is `Authentication<PublicUser>`, so
    `ctx.user?.id` works without casts.
  - **Action `path` validation**: viewset action paths must be plain URL
    segments (`'close'`); paths containing `:` params (e.g. `'/:id/close/'`)
    now throw at route build time with a pointer to the right shape.

## 0.8.1

## 0.8.0

### Minor Changes

- Internal `@tango-ts/*` dependencies are now `peerDependencies` instead of `dependencies`. Package managers therefore never install nested copies of sibling packages, eliminating the version-skew failures (diverging TS types, duplicate module instances) that previously required `resolutions` workarounds on every version bump.

  Migration: projects must list every `@tango-ts/*` package they transitively use in their own `package.json` — in particular add `@tango-ts/auth` and `@tango-ts/core-types` (peers of server/views/orm), and `@tango-ts/contrib-auth` + `@tango-ts/migrations` if you use the CLI. The scaffold template includes the full set. Existing `resolutions` entries for `@tango-ts/*` can be removed.

### Patch Changes

- Queries with relation joins now qualify unqualified local columns in `WHERE`
  and `ORDER BY` clauses with the base table name, fixing "ambiguous column"
  errors when the joined table shares a column name (e.g. filtering or ordering
  by `id` while using `selectRelated`).

## 0.7.0

### Patch Changes

- @tango-ts/core-types@0.7.0

## 0.6.0

### Minor Changes

- 2bf9fef: Add `.choices([...])` field modifier (Django's `choices`): pure metadata with no DDL change. The field's TypeScript type narrows to the literal union, serializers reject values outside the set, OpenAPI emits an `enum`, and the admin renders choice fields as selects in both list filters and forms.

### Patch Changes

- @tango-ts/core-types@0.6.0

## 0.5.0

### Patch Changes

- @tango-ts/core-types@0.5.0

## 0.4.0

### Patch Changes

- @tango-ts/core-types@0.4.0

## 0.3.0

### Minor Changes

- Production feedback from a real Vercel + PlanetScale deployment:

  - `f.foreignKey(..., { dbConstraint: false })` (Django's `db_constraint=False`)
    keeps the reference for joins/typing but skips FOREIGN KEY DDL — required on
    PlanetScale (Vitess), which rejects FK constraints.
  - `ensureMysqlDatabase` (used by `tango migrate`) now carries TLS settings onto
    the server-level connection, and tolerates managed MySQL that forbids
    `CREATE DATABASE` as long as the target database is reachable.
  - Boolean columns now come back from MySQL as `true`/`false` instead of
    tinyint `0`/`1` — a driver-level cast in `createMysqlConnection`, so the
    ORM, viewsets, and serializer output all see real booleans.
  - New `addOpenApiRoute(project)` in `@tango-ts/openapi` serves the generated
    OpenAPI 3.1 document (default `GET /openapi.json`); generated projects now
    wire it up out of the box.

### Patch Changes

- @tango-ts/core-types@0.3.0

## 0.2.2

### Patch Changes

- @tango-ts/core-types@0.2.2

## 0.2.1

### Patch Changes

- @tango-ts/core-types@0.2.1

## 0.2.0

### Minor Changes

- Production hardening and out-of-the-box Vercel deployment.

  - ORM: `QuerySet.orderBy/limit/offset/count`; viewset pagination now runs in SQL
    (`COUNT(*)` + ordered `LIMIT/OFFSET`) with deterministic ordering.
  - Middleware pipeline (`defineProject({ middleware })`) with built-ins: `cors`
    (incl. `OPTIONS` preflights), `securityHeaders`, `bodyLimit`, `requestLog`
    (structured logs with request IDs), plus a `Logger` contract.
  - Adapters: unhandled errors are logged instead of swallowed; streaming request
    body size cap (413); `@tango-ts/adapters/vercel` subpath export with
    `vercelHandler` for Vercel's Node runtime fetch handlers.
  - Config: shared `mysqlConfigFromEnv` with `TANGO_DATABASE_URL`/`DATABASE_URL`,
    TLS (`TANGO_DB_SSL`) and pool sizing (`TANGO_DB_POOL_SIZE`); refuses dev
    defaults when `NODE_ENV=production`; defaults to 1 pooled connection per
    instance on Vercel.
  - Serializers: `datetime`/`date` fields accept ISO 8601 strings over JSON.
  - Views/auth: per-request queryset scoping (`queryset` option; out-of-scope rows 404) and object-level permissions (`hasObjectPermission` on permission
    classes, `objectPermission` option).
  - CLI: `tango serve` reads `HOST`/`PORT`, drains in-flight requests on SIGTERM,
    and disposes the database pool; generated projects ship a Dockerfile,
    `.env.example`, `.gitignore`, `start` script, deploy guide, and a pre-wired
    Vercel entrypoint (`api/index.ts` + `vercel.json`).

### Patch Changes

- @tango-ts/core-types@0.2.0

## 0.1.2

### Patch Changes

- @tango-ts/core-types@0.1.2

## 0.1.1

### Patch Changes

- @tango-ts/core-types@0.1.1

## 0.1.0

### Minor Changes

- Publish the first public Tango package release.

### Patch Changes

- Updated dependencies
  - @tango-ts/core-types@0.1.0
