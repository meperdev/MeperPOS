---
date: 2026-12-28
layer: "02"
title: A scanned code answers with the barcode carrier, and is never a LIKE pattern
paths:
  - backend/src/products/products.service.ts
tests:
  - backend/src/products/products.quick-search.postgres.spec.ts
---

`quickSearch` took the first row matching the code as barcode or SKU, with no
order, so a product whose SKU equalled another one's barcode could be sold in
its place. It now reads every candidate and picks exact barcode, barcode
ignoring case, exact SKU, then SKU ignoring case.

The same lookup also showed that Prisma's insensitive `equals` is an `ILIKE`
on PostgreSQL that does not escape its value: `%%%%` returned a product,
`A_1` returned `AB1`, `A\1` did not find itself and a trailing `\` answered
with a database error. The code is escaped before the query. A mocked Prisma
cannot see any of this, so the rule is pinned against a real PostgreSQL.
