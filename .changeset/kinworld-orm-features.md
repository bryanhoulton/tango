---
'@tango-ts/core-types': minor
'@tango-ts/orm': minor
'@tango-ts/migrations': minor
'@tango-ts/serializers': minor
'@tango-ts/views': minor
'@tango-ts/openapi': minor
'@tango-ts/admin': minor
'@tango-ts/admin-ui': minor
---

New field types, multi-column uniques, and Django's `QuerySet.update()`, on MySQL and PostgreSQL.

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
