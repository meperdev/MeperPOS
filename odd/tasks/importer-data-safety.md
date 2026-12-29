# Importer data safety (phase 1)
Branch: fix/importer-data-safety from origin/master f2d76297. Worktree MeperPOS-worktrees/importador-fase-1. No push, PR or merge without the user.
Checks (backend/): `npm run test -- --testPathPatterns=imports`, `npm run test -- --testPathPatterns=permission-matrix`, `npm run lint:ci`, `npm run build`.

## Specs
The quoted table and sentences are the audit findings the user approved ("SI, arranca con la 1").

S1. «Precios corruptos sin aviso: pasa cuando la celda es texto; las numéricas entran bien.» `$ 1.500` was stored as 1,5; `1.500.000` as 1,5; stock `1.000` as 1.
  - Text: strip a non-numeric prefix/suffix (`$ 1.500`, `COP 1.500`, `10 unidades`), keep the sign. What remains must be one well-formed number, else `null` (the row reports its existing INVALID_* error): `12 x 500`, `1e3`, `10-20`, `1.50.00` are errors, never a guess. So is a number with a written scale: `25 mil`, `10K`, `1,5 millones`.
  - Whitespace (also NBSP) inside the number is a thousands separator only: `1 500 000` is 1500000.
  - One kind of separator: `1.500`, `1,500`, `25.000`, `1.500.000`, `1,500,000` are thousands (groups of three after a 1-3 digit group that does not start with 0). Otherwise a single separator is decimal: `1,5`, `1500.5`, `0,500`, `1500.000` (= 1500).
  - Both kinds: the last one is the decimal separator, the other must group by three: `1.500,50`, `1,500.50`.
  - A NUMERIC Excel cell (or a formula with a numeric result) must keep its exact value: numeric 2.375 stays 2.375 and never becomes 2375, in the first run AND when the row is retried with other fields corrected. So numbers must travel as numbers from the cell reader to the parser, not as text. SKU and barcode columns keep their current text rules.
  - A tax rate above 100 is INVALID_TAX_RATE (text `19.000` now reads as 19000 and must not be stored).

S2. «La plantilla trae filas de ejemplo que se importan: si un admin no borra la hoja Usuarios, crea un cajero `ejemplo@correo.com` con una contraseña conocida.»
  - Entity sheets of both templates (full and products) contain only the header row. The examples move to the Instrucciones sheet (one line per sheet, field: example). The password example there is a description of the policy, never a usable password.
  - Importing the untouched template creates nothing (it answers the existing "no contiene filas" error).
  - Templates already downloaded still carry the old row: a Usuarios row whose password is the published `ContrasenaSegura123` is INVALID_PASSWORD, with a message telling the person to choose another one.

S3. «Un cajero puede crear productos y proveedores llamando a la API de importación. El alta normal es solo para ADMIN.»
  - Every route of ImportsController is `@Roles(OrgRole.ADMIN)`. Update the permission-matrix snapshot, and only the import rows may change in it. Keep the existing usuarios sheet gate as it is.

S4. «Un archivo de 6 KB puede tumbar el servidor: con una celda perdida en la fila 200.000 tardó 6 s y usó 710 MB.»
  - Both importers walk only the rows that exist in the file and only the columns that have a header. Reported row numbers do not change. A stray cell at row 1048576 must parse without creating the rows in between.

S5. «El reintento de productos se rompe: si falló al guardar, al reintentar responde "SKU duplicado" contra sí mismo.»
  - In the multi-sheet importer, a product row that was not created must not keep its SKU or barcode reserved: creation failure on the first run, creation failure on a retry, and a retry refused by the plan limit. A SKU or barcode of a row that WAS created stays a duplicate.

S6. «Fórmulas con resultado 0 y errores `#N/A`: entran como nombre o SKU `[object Object]`.»
  - A formula reads as its result, including 0, false and empty text (ExcelJS drops falsy results from `cell.value`; `cell.result` keeps them). No cell ever reads as `[object Object]` (also a hyperlink whose text is rich text).
  - A cell holding an Excel error (`#N/A`, `#REF!`, `#VALUE!`, `#DIV/0!`, `#NAME?`, `#NUM!`, `#NULL!`), direct or as a formula result, in a mapped column makes that row an error `INVALID_CELL` naming the field, for the four sheets. It is never imported and never replaced by a default (blank cost, generated SKU). Correcting that field on retry imports the row.

## Tasks
- [x] T1 S1 S6 — cell reading and number parsing (Risk: item 1). 852b221c, 9e5a3d3b and the e85ebfef, bc197d83.
- [x] T2 S4 — bounded worksheet walk. a60b8f2e.
- [x] T3 S5 — release the keys of a product row that was not created. 1d532bb9.
- [x] T4 S2 S3 — template without importable samples, ADMIN-only import routes (Risk: items 2 and 3). 08fe4c83.
- [x] T5 — bug-rules entry, independent verification, native review.

## Log
L1. 2026-12-28, user: «BUeno quiero saber que tan funcional y completo esta hoy el importador y que podemos mejorar en cuanto a casos de uso, fugas, datos que pueden ser un campo pero no esta o estuvo bien definido en le excel. Y que tanto soporte podemos dar a imagenes en la importacion masiva. TAmbien revisa tema de carga como va la cosa. No quiero un importador lento o mal oiptimizado.» Audit answered with five phases; phase 1 is «Seguridad y datos: los seis puntos graves».
L2. 2026-12-28, user: «SI, arranca con la 1».
L3. Out of this phase, reported as later work: percent-formatted tax cells (0.19), preview, missing fields, batching, persistent jobs, upsert, images, decompressed-size cap. The product-only importer has no retry bug (its retry does not read the seen keys).
L4. Worker (T1-T4), RED observed per task. Parent found that a formula error under a date format threw and refused the whole file; RED then fixed. `imports|permission-matrix`: 19 suites, 270 tests (baseline 17, 202); tsc and eslint 0 errors. Measured: a cell at row 1048576 reads in 136 ms and 139 MB (before: row 200000 took 6 s and 710 MB).
L5. Accepted limits: `.5`, `1500-` and `COP.1500` are rejected; samples of products, customers and suppliers in templates downloaded before still import (only the published password is refused).
L6. Independent verification of f2d76297..37b30ccc: S1-S6 met, no regression in valid files. Full backend suite 6017 passed, 214 skipped, 0 failed. Its findings fixed afterwards: a written scale read as the bare number, and the missing INVALID_CELL label. Accepted: a formula whose file carries no cached result (written by a script, never by Excel) reads as blank, so cost and tax take their defaults; ExcelJS cannot tell it from an empty text result. Phase 2 makes those defaults visible.
L7. Native review of f2d76297..bc197d83 (risk, reliability) approved, review-b5881270cb75264f. Non-blocking follow-ups: refuse the password placeholder text of Instrucciones; other written scales (`25 miles`, `1,5 M`); a client that sends an unchanged number back as text on retry (today's screen sends only the edited field); plan gate against released codes, untested at the limit. Slice: f2d76297..HEAD, about 1300 changed lines with tests; delivery shape pending the user.
