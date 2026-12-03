---
date: 2026-12-03
layer: "02"
title: A product opening cannot commit stock without its kárdex entry
source: "Read-only module 3 inventory audit, finding 3 (opening stock without its opening movement)"
pr:
paths:
  - backend/src/products/products.service.ts
tests:
  - backend/src/imports/imports.service.spec.ts
---

`ProductsService.create` wrote the product row and only then, in a second
statement, the opening `PURCHASE` movement that explains its initial stock (and
the site balance the `Product AFTER INSERT` trigger had already opened in the
insert's own transaction). A failure between the two reported the creation as
failed while the product, the site stock and the aggregate remained, with no
journal entry that accounted for the units. On import the same partial write
surfaced differently: the row was reported with `IMPORT_ROW_FAILED`, but the
retry of an explicit SKU then failed with `DUPLICATE_SKU_DB` against the
product the failed attempt had left behind.

The insert, the default-site resolution and the movement now run in one
`$transaction(async (tx) => …)` callback; the movement is written through the
same `createInventoryMovement` helper with `tx.inventoryMovement`, so its shape
and the trigger's site row are unchanged. The plan-limit cache is invalidated
only after the callback commits, because a rolled-back opening leaves no
product whose count could be stale. `ImportsService` needs no change: each row
already delegates to `create`, so a failed row now leaves no product and a
fresh import job accepts the same explicit SKU.

The regression exercises the public services against a transaction-aware
in-memory store in `imports.service.spec.ts`. The site row stands in for the
database trigger; the test does not execute PostgreSQL.
It pins the committed product, site row and `PURCHASE` movement
(`quantity 10`, `previousStock 0`, `newStock 10`, `locationId` = default site)
with the cache evicted only after both exist; a failing movement leaves no
product, no site stock and no movement; and the import retry of the same
explicit SKU succeeds in a fresh job. Existing create tests keep the zero-stock,
service and untracked paths movement-free.
