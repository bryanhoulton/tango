# @tango-ts/admin-ui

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

## 0.9.0

## 0.8.1

## 0.8.0

### Minor Changes

- Admin functions: `addAdminRoutes` now exposes staff-runnable functions (every
  function owned by the project's apps by default, or an explicit `functions`
  list). Each function gets a `POST /functions/:app/:name/` endpoint guarded by
  the admin's authentication/permission classes, and the UI lists them in a new
  Functions sidebar section with a run screen (`#/f/<app>/<name>`) that submits a
  JSON payload and shows the result. The sidebar now also groups models by their
  owning app (Django-style admin index), and the document title reflects the
  project's admin site title.

## 0.7.0

### Patch Changes

- 277c847: Admin list views show a loading state when switching models instead of flashing the previous model's rows, and out-of-order responses can no longer overwrite the current page.

## 0.6.0

### Minor Changes

- 2bf9fef: Add `.choices([...])` field modifier (Django's `choices`): pure metadata with no DDL change. The field's TypeScript type narrows to the literal union, serializers reject values outside the set, OpenAPI emits an `enum`, and the admin renders choice fields as selects in both list filters and forms.

## 0.5.0
