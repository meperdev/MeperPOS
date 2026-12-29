---
date: 2026-12-28
layer: "02"
title: An import accepts what the create form accepts, says what it assumes and can be previewed
source: Importer audit, phase 2
paths:
  - backend/src/imports/helpers/dto-check.ts
  - backend/src/imports/helpers/column-detector.ts
  - backend/src/imports/helpers/cell-value.ts
  - backend/src/imports/engine/handlers/product.handler.ts
  - backend/src/imports/engine/import-notices.ts
  - backend/src/imports/multi-sheet-import.service.ts
  - backend/src/imports/helpers/worksheet-reader.ts
  - backend/src/imports/engine/handlers/customer.handler.ts
tests:
  - backend/src/imports/import-transparency.spec.ts
  - backend/src/imports/helpers/column-detector.spec.ts
  - backend/src/imports/helpers/cell-value.spec.ts
  - backend/src/imports/helpers/validators/user.spec.ts
  - frontend/src/app/settings/(data)/data/import-preview.test.tsx
  - backend/src/imports/template.service.spec.ts
  - backend/src/imports/imports.controller.spec.ts
  - backend/src/imports/imports.service.int.spec.ts
  - backend/src/common/guards/permission-matrix.spec.ts
---

The importer dropped fields the create forms offer (address, plate, bank
account, product type, stock tracking, tax code), refused the Spanish labels the
UI shows (`Ahorros`, `Cajero`), and called the create services without the
checks their controllers apply, so a 500-character name or a malformed email
was saved. A tax cell formatted as 19% was read as 0,19, and Excel's own empty
`Hoja2` refused the whole file.

A row is now checked against the same create DTO its controller uses, the alias
tables that drive both detection and the template carry every form field, and a
test reads the template's own headers back.

Uploading also wrote at once: unknown columns and sheets were dropped, cost,
SKU, category and inherited tax were assumed, and a rejected sheet gave no
reason. An import can now be previewed: one dry run, shared with the plan gate,
says what would be created, refused, ignored and assumed, and writes nothing
until it is confirmed. A test compares the preview's counts and errors with
what the confirmed run does.

The independent verification found what that still missed. The plate was
written with the vehicles module off, because the importer called
`CustomersService` without the module check `CustomerPlateInterceptor` applies
to `POST /customers`; it is now read once per sheet. A row that failed to parse
kept its generated SKU and inferred cost as if the file had written them, so a
retry lost both notices; a failed row now keeps only what was written. A users
sheet without a header row showed its first row, password included, as column
names; an unrecognised column there is now known by its position. Password messages are in Spanish and the
focus returns to a file input that the keyboard can reach.
