# Importer transparency (phase 2)
Branch: feat/importer-transparency, stacked on fix/importer-data-safety (phase 1). Same worktree. No push, PR or merge without the user.
Backend checks (backend/): `npm run test -- --testPathPatterns='imports|permission-matrix'`, `npx tsc --noEmit -p tsconfig.json`, `npm run lint:ci`. Frontend (frontend/): `npx vitest run src/components/imports "src/app/settings/(data)" src/hooks/useImport.test.ts src/contexts`, `npx tsc --noEmit`, `npm run lint:ci`, `npm run build`.

## Specs
Approved by the user as «Transparencia: vista previa, avisos de lo ignorado o asumido, y los campos faltantes.» Rule for every choice: the importer offers and validates what the create form offers and validates.

S1. Missing fields, from the audit: «Proveedores: dirección, contacto, banco y número de cuenta», «Clientes: dirección, referencia y placa de la moto», «Productos: código de impuesto, tipo (producto o servicio), si maneja stock».
  - They get aliases, template column, example, editable field (retry) and reach the create service. Aliases (normalized): direccion|address|domicilio; referencia|punto_referencia (clientes); placa|placa_moto|placa_de_la_moto|matricula; contacto|nombre_contacto|nombre_de_contacto|persona_de_contacto|contact_name; banco|bank|entidad|banco_entidad; numero_cuenta|numero_de_cuenta|cuenta|account_number|llave; tipo_producto|tipo_de_producto|product_type (never `tipo`, which is the category); maneja_inventario|maneja_stock|controla_stock|tracks_stock; codigo_impuesto|codigo_de_impuesto|tax_code.
  - Labels the UI itself uses must be recognised: `Impuesto (%)`, `IVA (%)`, `IVA %`, `Banco / Entidad`, `Número de cuenta o Llave`.
  - type: Producto/Servicio (or PRODUCT/SERVICE), default product. tracksStock: Sí/No (also true/false, 1/0, x), default yes. A service or an untracked product may leave Stock blank (it is 0); a tracked product still needs it. taxCode: IVA/INC/ICA (check the enum), only with a tax above 0, otherwise a row error.
S2. «Valores en español: `Ahorros`, `Frecuente` o `Cajero` se rechazan.» Accept, ignoring case and accents, the labels the UI shows besides the enum codes: Ahorros, Corriente; VIP, Frecuente, Ocasional, Inactivo; Cajero, Inventario, Bodega, Administrador, Admin.
S3. A row must satisfy the create DTO of its entity (class-validator, same class the controller uses) before it is created: lengths, email, enums. One shared helper, no copied limits. A violation is a row error `INVALID_FIELD` naming the field, with a Spanish message (too long says the maximum; bad email says so). Existing specific codes keep winning when they already cover the case.
S4. A tax cell formatted as a percentage (19% stored as 0.19) reads as 19. Only the tax column; text `19%` already reads as 19.
S5. A completely blank worksheet (Excel's own `Hoja2`) no longer refuses the file; it is ignored. A file where every sheet is blank keeps answering the existing error.
S6. Preview: «vista previa». Uploading shows what would happen and writes nothing: no product, category, customer, supplier, user, vehicle or movement. The import starts only on confirm. Confirm validates everything again. Preview and gate share one dry run (today `countRowsThatWouldCreate`), so they cannot disagree. The dry run also finds barcodes in the database and emails registered in any organization.
S7. Notices: «avisos de lo ignorado o asumido». Aggregated per sheet and code, never one per row in the payload, in the preview and in the final status:
  - ignored: `UNKNOWN_COLUMNS` (header names), `DUPLICATE_COLUMNS` (two columns for one field: which one is used), and unknown sheet names at file level (never `Instrucciones`, never blank sheets).
  - assumed: `COST_INFERRED` (cost = sale price), `SKU_GENERATED`, `CATEGORY_CREATED` and `CATEGORY_REACTIVATED` (names), `TAX_INHERITED` (tax blank or 0 while the category charges a tax: the product WILL be taxed at that rate).
  - Two columns with the identical header: the first one is used, like two aliases of one field (today the last wins, even blank).
S8. «Si se rechaza una hoja entera, la pantalla no dice por qué.» Preview and result say it: missing columns by their Spanish names, plan limit, role.
S9. An ADMIN row refused because the importer is not the primary owner says so (`FORBIDDEN_ROLE`: only the owner can create administrators) instead of a generic failure.
S10. The template's password help cannot be used as a password: the example line leaves the password out and a separate line states the policy.

S12. Corrections of the independent verification:
  - The plate follows the vehicles module, as POST /customers does. With the module disabled the plate column is ignored: the customers are created without plate, no vehicle is written, and the preview and the result carry one `DISABLED_COLUMNS` notice (kind: ignored; `items` = the header; message says the vehicles module is off). The module is read once per sheet, never per row. A retry cannot write a plate either.
  - A row corrected by retry keeps saying what was assumed: SKU_GENERATED and COST_INFERRED appear in the status whatever field made the row fail.
  - A header row that is really data must not expose a password: in the usuarios sheet, an unrecognised header is shown as its column position (`columna 2`), never its text, in `columns` and in every notice.
  - After «Elegir otro archivo» or an expired preview the focus goes to the file choice.
  - Password policy messages reach the importer in Spanish.

### API contract (frozen; backend and frontend are built in parallel against it)
All ADMIN, same guards and file limits as `POST /imports/full`, which stays as it is (preview and confirm in one step).
- `POST /imports/full/preview` (multipart `file`) -> 201 `ImportPreview`. A new preview discards the same user's previous unconfirmed one.
- `POST /imports/:jobId/confirm` -> 201 `{ jobId, totalRows, sheets: [{ sheetId, status, totalRows }] }` (the shape `POST /imports/full` returns). 404 unknown, expired, or another user or organization; 409 when it was already confirmed.
- `GET /imports/:jobId/status`: unchanged shape, plus `notices` in every sheet and `ignoredSheets` at the top. `status` is `PREVIEW` for an unconfirmed job. `warnings` counters count the rows with assumed values.

```ts
type ImportNoticeCode = 'UNKNOWN_COLUMNS' | 'DUPLICATE_COLUMNS' | 'COST_INFERRED' | 'SKU_GENERATED'
  | 'CATEGORY_CREATED' | 'CATEGORY_REACTIVATED' | 'TAX_INHERITED' | 'DISABLED_COLUMNS';
interface ImportNotice {
  code: ImportNoticeCode;
  message: string;      // Spanish, sentence case, complete: the UI renders it as is
  count: number;        // rows affected, or number of columns/categories
  rows: number[];       // first 5 Excel row numbers; [] when it is about columns
  items: string[];      // column headers or category names, first 20; [] otherwise
}
interface ImportPreviewSheet {
  sheetId: ImportSheetId;
  totalRows: number;
  willCreate: number;   // 0 when rejected
  errorCount: number;   // rows that would fail
  rejected: boolean;
  rejectionMessage?: string;          // Spanish, complete
  missingRequiredFields: string[];    // field keys
  columns: { header: string; field: string | null }[];  // field null = ignored
  notices: ImportNotice[];
  errors: { row: number; code: string; message: string; field?: string }[]; // first 100
  sample: { row: number; values: Record<string, string> }[]; // first 5 creatable rows, field -> value as it will be saved; never a password
}
interface ImportPreview {
  jobId: string;
  fileName: string;
  totalRows: number;
  willCreate: number;
  errorCount: number;
  ignoredSheets: string[];
  sheets: ImportPreviewSheet[];   // only recognised sheets
}
```

### Screen (Administración > Importar y exportar)
S11. Choosing a file and pressing «Revisar archivo» shows the preview; «Importar N filas» confirms; «Elegir otro archivo» goes back. With 0 creatable rows the import button is disabled and the screen says why.
  - Per sheet, in this order: result in one line (N se crearán, N con error), rejection reason, notices (what is assumed separate from what is ignored), errors with row number, a sample of how the data will be saved, and the column map on demand. Rows with errors do not block the rest: the screen says they can be fixed in the file now or one by one afterwards.
  - The preview survives navigating inside the app, like the running job; an expired one (404 on confirm) asks to choose the file again; 409 moves on to the status.
  - The result shows the same notices and rejection reasons. The error table labels the new codes and fields.
  - Existing primitives, tokens and Spanish sentence case; keyboard and screen reader usable; readable at 360 px.

## Tasks
- [x] T1 S1-S5 S9 S10 — backend: fields, labels, DTO check, percentages, blank sheets, template (Risk: item 1). 79f337bc.
- [x] T2 S6 S7 S8 — backend: dry run, preview and confirm routes, notices (Risk: item 2, new ADMIN routes). d80ec5ff.
- [x] T3 S8 S11 — frontend: preview screen, result notices, labels. bd1a857e.
- [x] T5 S1 S4 S7 S11 S12 — corrections of L6 (Risk: items 1 and 2). Folded into the three commits above.
- [x] T4 — visual check, independent verification, docs, native review.

## Log
L1. 2026-12-28, user on phase 1's close («¿Hago push y abro el PR? [...] Después seguiría con la fase 2: vista previa, avisos y campos faltantes»): «NO, continua con la fase 2».
L2. Left out on purpose, no create form offers them today: preferred supplier (not in the create DTO, and products run before suppliers), active, site of the initial stock, user sites. Manual column mapping, batching, persistent jobs, upsert and images are later phases.
L3. The job stays in the memory of one process, as today; a restart between preview and confirm answers 404.
L4. Workers T1-T3, RED observed. Browser check on the isolated e2e stack (temporary spec, not committed) with a real workbook: preview 63 to create, 6 not; confirm created exactly 63 (61 products, 1 supplier, 1 user). Stored rows read back from PostgreSQL: `$ 21.500` = 21500, stock text `1.000` = 1000, 19 % cell = 19.00, service untracked with stock 0, account 01234567890 kept its zero, Ahorros = SAVINGS, Cajero = CASHIER. No horizontal overflow at 360 px. Accents of the importer messages fixed afterwards.
L5. Known and left: generated SKUs come from the row number, so a second file without SKUs reports DUPLICATE_SKU (this also stops importing the same file twice); belongs with the upsert phase. New category names have no length limit.
L6. Independent verification of 4ec31255: S2-S6 and S8-S11 met; S1 (plate ignores the vehicles module) and S7 (notices lost on retry) unmet, see S12. Preview of 5,000 rows 0.5-2.0 s with a flat number of queries (4-5 products, 14 for four sheets); 5,000 errors are 9.6 KB. Full suites with the accents: backend 6095 passed, frontend 3337 passed, 0 failed. The legacy /imports/products reads percent cells, `Impuesto (%)` and repeated headers like the multi-sheet importer: accepted, same defect fixed in the shared reader.
L7. T5 done. Dropped from S12: telling the literal format `0\%` from `0%`. ExcelJS erases the difference on load, and the only way was patching its internal format reader for the whole process; such a format is rare and the preview shows the tax before anything is saved.
L8. The native review refused the whole range (context budget), so the unpublished history was rewritten into three slices with the same final tree: 79f337bc fields and checks, d80ec5ff preview and notices, bd1a857e screen. Hashes in L4-L6 name the earlier history.
L9. Final tree: backend 6115 passed, 214 skipped, frontend 3339 passed, 0 failed. Native review: 79f337bc approved (review-69b8f90920709085), d80ec5ff approved (review-34b671c0fa464b27), bd1a857e not due (medium). Non-blocking follow-ups: a preview tells an ADMIN whether an email exists in another organization, without creating anything (the import already did, one creation at a time); two overlapping previews of the same user keep the one that finishes last; a status read of an unconfirmed preview omits the disabled plate notice; add a retry test that writes an assumed cost and SKU. This branch (feat/importer-transparency-slices) is the one to publish; feat/importer-transparency keeps the earlier history.
