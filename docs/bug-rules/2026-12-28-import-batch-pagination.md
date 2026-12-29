---
date: 2026-12-28
layer: "02"
title: A list paged by creation time settles its ties by id
source: Independent verification of the batched importer
paths:
  - backend/src/products/products.service.ts
  - backend/src/customers/customers.service.ts
  - backend/src/exports/exports.service.ts
tests:
  - backend/src/products/products.create-batch.int.spec.ts
  - backend/src/customers/customers.create-batch.int.spec.ts
---

Rows inserted together share `createdAt`. With that as the only sort key,
PostgreSQL may order them differently on every page, so a product could appear
twice and another never, in the POS grid among others. While the importer
created one row per transaction the times differed and nobody saw it. The lists
of products, customers and inventory movements now break ties by `id`, and two
integration tests page through a batch on a real database and expect every row
once.
