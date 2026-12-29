---
date: 2026-12-28
layer: "01+02"
title: An import never guesses a number, never creates a sample and is for admins only
source: Importer audit, phase 1
paths:
  - backend/src/imports/helpers/row-validator.ts
  - backend/src/imports/helpers/cell-value.ts
  - backend/src/imports/helpers/worksheet-reader.ts
  - backend/src/imports/engine/handlers/product.handler.ts
  - backend/src/imports/template.service.ts
  - backend/src/imports/imports.controller.ts
tests:
  - backend/src/imports/engine/handlers/product.handler.spec.ts
  - backend/src/imports/helpers/worksheet-reader.spec.ts
  - backend/src/imports/multi-sheet-import.service.spec.ts
  - backend/src/imports/imports.service.spec.ts
  - backend/src/imports/template.service.spec.ts
  - backend/src/imports/imports.controller.spec.ts
  - backend/src/common/guards/permission-matrix.spec.ts
---

`$ 1.500` in a text cell was stored as 1,5 and a stock of `1.000` as 1: the
parser guessed what a lone dot meant. Text must now hold one well-formed number
with thousands in groups of three, numeric cells travel as numbers, and a cell
with an Excel error is reported instead of read as `[object Object]` or
defaulted.

A stray cell far below the data made both importers create every row above it;
one shared reader now walks only the rows in the file and the columns with a
header. A product row that failed to save kept its SKU and barcode reserved and
was its own duplicate on retry. The templates carried sample rows that imported
as real records, one of them a cashier with a published password. A cashier
could create products and suppliers through the import API, which is now for
admins only, as pinned by the permission matrix.
