---
date: 2026-12-28
layer: "02"
title: An import keeps the zeros of a code and refuses one in scientific notation
paths:
  - backend/src/imports/helpers/cell-value.ts
  - backend/src/imports/engine/handlers/product.handler.ts
  - backend/src/imports/template.service.ts
tests:
  - backend/src/imports/imports.service.spec.ts
  - backend/src/imports/multi-sheet-import.service.spec.ts
  - backend/src/imports/engine/handlers/product.handler.spec.ts
  - backend/src/imports/template.service.spec.ts
---

A numeric cell was read by its value alone, so a code shown as `0000000007701`
through a zero-only number format was stored as `7701`, and a code the
spreadsheet had already turned into `7.70E+12` was stored as that text. Both
importers now read cells through one helper that applies the zero-only format,
the shared row parser rejects a barcode in scientific notation (also on retry)
and drops a leading apostrophe, and both templates format SKU and barcode as
text. Zeros lost in a cell without that format cannot be detected.
