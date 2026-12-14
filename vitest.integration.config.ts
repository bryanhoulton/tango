import { defineConfig } from 'vitest/config'

// Integration tests run against REAL databases (see docker-compose.yml): every
// suite runs once per database project below, parameterized through
// TANGO_TEST_DATABASE_URL (test/database.ts) — never forked per dialect.
// Per project policy these NEVER skip when a DB is missing — they fail loudly.
// Run one database with `--project mysql|postgres|pgbouncer`.
const DATABASES: Readonly<Record<string, string>> = {
  mysql: process.env.TANGO_TEST_MYSQL_URL ?? 'mysql://root:tango@127.0.0.1:3307/tango_test',
  postgres:
    process.env.TANGO_TEST_POSTGRES_URL ?? 'postgres://postgres:tango@127.0.0.1:5433/tango_test',
  // Postgres through PgBouncer in transaction mode: proves the ORM never
  // relies on session state or named prepared statements.
  pgbouncer:
    process.env.TANGO_TEST_PGBOUNCER_URL ?? 'postgres://postgres:tango@127.0.0.1:6433/tango_test'
}

export default defineConfig({
  resolve: {
    alias: {
      '@tango-ts/adapters': new URL('./packages/adapters/src/index.ts', import.meta.url).pathname,
      '@tango-ts/auth': new URL('./packages/auth/src/index.ts', import.meta.url).pathname,
      '@tango-ts/cli': new URL('./packages/cli/src/index.ts', import.meta.url).pathname,
      '@tango-ts/contrib-auth': new URL('./packages/contrib-auth/src/index.ts', import.meta.url).pathname,
      '@tango-ts/core-types': new URL('./packages/core-types/src/index.ts', import.meta.url).pathname,
      '@tango-ts/functions': new URL('./packages/functions/src/index.ts', import.meta.url).pathname,
      '@tango-ts/http': new URL('./packages/http/src/index.ts', import.meta.url).pathname,
      '@tango-ts/migrations': new URL('./packages/migrations/src/index.ts', import.meta.url).pathname,
      '@tango-ts/openapi': new URL('./packages/openapi/src/index.ts', import.meta.url).pathname,
      '@tango-ts/orm': new URL('./packages/orm/src/index.ts', import.meta.url).pathname,
      '@tango-ts/realtime': new URL('./packages/realtime/src/index.ts', import.meta.url).pathname,
      '@tango-ts/router': new URL('./packages/router/src/index.ts', import.meta.url).pathname,
      '@tango-ts/serializers': new URL('./packages/serializers/src/index.ts', import.meta.url).pathname,
      '@tango-ts/server': new URL('./packages/server/src/index.ts', import.meta.url).pathname,
      '@tango-ts/views': new URL('./packages/views/src/index.ts', import.meta.url).pathname
    }
  },
  test: {
    include: ['packages/**/*.integration.test.ts'],
    exclude: ['**/node_modules/**'],
    // A real DB connection + schema setup needs more than the 5s default.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Database state is shared (postgres and pgbouncer are the same server);
    // run integration files serially to avoid races.
    fileParallelism: false,
    projects: Object.entries(DATABASES).map(([name, url]) => ({
      extends: true,
      test: { name, env: { TANGO_TEST_DATABASE_URL: url } }
    }))
  }
})
