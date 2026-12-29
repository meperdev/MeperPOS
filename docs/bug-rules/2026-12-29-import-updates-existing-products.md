---
date: 2026-12-29
layer: "01+02"
title: An import updates an existing product only with what the file writes, once, and only when asked
source: Importer phase 4, odd/tasks/importer-upsert.md
pr:
paths:
  - backend/src/products/products.service.ts
  - backend/src/imports/engine/handlers/product.handler.ts
  - backend/src/imports/engine/product-catalog.ts
  - backend/src/imports/engine/product-update.ts
  - backend/src/imports/multi-sheet-import.service.ts
tests:
  - backend/src/products/products.update-batch.int.spec.ts
  - backend/src/imports/import-upsert.int.spec.ts
---

Updating products from a file is where a create default (cost = price,
category «General», tax 0, minimum 0, a generated SKU) or a second application
of the same quantity can silently corrupt stored data.

- An update is built from the raw cells by its own parser
  (`parseWrittenRow`), never from the parsed data of a create, and a failed
  row keeps its raw cells, so a retry cannot reapply a default either.
- The type `ProductFieldChange` holds only the fields a batch may write: no
  SKU, type, tracking, stock or active flag.
- `resolveProductChange` is the one implementation of the rules, used by the
  preview and by `updateBatch` on the locked values.
- A batch whose outcome is unknown is reported `UNCONFIRMED` and refuses a
  retry; a product the run did not find is never updated by a retry.
- `Product` has a BEFORE UPDATE trigger, so Postgres picks the row lock from
  the columns named in `SET`: naming `barcode` takes `FOR UPDATE` and
  deadlocks with a sale, which `updateBatch` avoids and a test pins.
- Only the literal `existing: 'update'` and `stock: 'add' | 'replace'` change
  anything. `@ValidateNested` accepts lists, so the nested body also needs
  `@IsObject`; the code applying updates tests for `'update'`, never for the
  absence of `'skip'`.
- `ValidationResult` separates a new row from a matched one, which holds no
  `data` to create from. A batch that falls back does not re-read a matched
  row, and a retry of one creates a product only for a code written then.
- A retry holds its row error while it runs: the same request again is a 409.
- A SKU alike only without accents or `ñ` is another code: an error, never a
  match.
- Which listed changes a stock choice applies, per site, is decided by the
  server with `planUpdate`; the screen never re-derives which rows would fail.
