# Importer updates existing products (phase 4)
Branch: feat/importer-upsert, stacked on feat/importer-batching. Worktree MeperPOS-worktrees/importador-cortes. No push, PR or merge without the user.
Checks, one at a time through /tmp/importer-phase2/capped.sh (host without swap, killed twice by OOM): backend/ `npx jest --maxWorkers=2 --testPathPatterns='imports|products|permission-matrix'`, `npx tsc --noEmit -p tsconfig.json`, `npx eslint --quiet <changed>`; frontend/ `npx vitest run --maxWorkers=2 src/components/imports "src/app/settings/(data)" src/hooks/useImport.test.ts src/contexts`, `npx tsc --noEmit`.

## Specs
From the user: «Actualización masiva de productos por SKU o código de barras» and, on what happens to the stock, «apoyo que no lo tocaria, pero entonces que decida la persona? si sumarlo o reemplazarlo?», answered with: the person decides in the preview, updating is optional, before and after are visible, every stock change leaves a movement, a blank cell never erases.

S1. Choice. For products that already exist the person picks: **leave them as they are** (default) or **update them**. When updating, the stock is: **do not touch** (default), **add** the file's quantity, or **replace** it with the file's quantity. Nothing in the file or a stale client can turn updating on: without an explicit choice nothing existing changes.
S2. Match. By SKU first, then by barcode.
  - SKU: exact, else ignoring only upper/lower case when only one product fits; two candidates are a row error, never a guess. A SKU that is alike only without accents or tildes (`PINA` and `PIÑA`) is another code: the row is an error that names the similar one.
  - A row WITHOUT a written SKU never matches by SKU: a generated one is not an identity.
  - SKU of one product and barcode of another, or a barcode whose product has a different SKU than the written one: row error naming the product.
  - Two file rows for the same product: the second is a file duplicate, as today.
  - A deactivated product is never updated or reactivated: when updating it is a row error that says it is deactivated.
S3. A blank cell or an absent column keeps what is stored. Only written cells change: name, sale price, cost, category, tax and tax code, minimum stock, description, and barcode (when the match was by SKU and it is free). No create default (cost = price, General, tax 0, minimum 0, generated SKU) may ever reach an existing product, in the run, the one-by-one path or a retry. A written tax of 0 does remove the tax. Type, inventory tracking and SKU are never changed; if the file writes a different one, a notice says it was not applied.
S4. An updated product obeys the rules of PUT /products/:id: valid price, tax and tax code, promotion still valid against the new price, barcode unique, category of the organization, version bumped, and the same audit entry that route leaves.
S5. Stock. Add and replace act on ONE site: the only one, or the one the person picks when there are several (required then; it must be active, of the organization and writable by the person). Replace sets that site's balance, never the total. Each change is one movement ADJUSTMENT_IN/OUT with the reason `Importación: suma de existencias` or `Importación: conteo físico`; no difference, no movement. Below the reserved quantity: row error. A quantity for a service or untracked product when adding or replacing: row error. Creates keep opening their stock on the default site.
S6. Fields and stock of a row are saved together or not at all. A row is never applied twice: when a batch fails with a rollback that is certain, its rows go one by one; when the outcome is unknown (connection lost) its rows are reported as not confirmed and are not applied again.
S7. A price list is enough: a file with SKU or barcode and only the columns to change is accepted when at least one row matches an existing product. Its rows that match nothing say what is missing to create them. With no match at all the sheet is rejected for its missing columns, as today.
S8. Existing products stop being errors in the preview and the result: they are «ya existen», counted apart (skipped when not updating; updated; without changes).
S9. Generated SKUs take the next free `IMP-` number instead of colliding with an earlier file. So that importing the same file without codes twice does not duplicate the catalogue, a row without SKU and barcode whose name (ignoring case and accents) already exists is a row error asking for its SKU.
S10. Speed: queries depend on the batches, not on the rows, for updates too.
S11. The other sheets (customers, suppliers, users) keep creating only.

S13. Corrections of the independent verification:
  - Updating needs the literal choice `existing: 'update'`; any other shape (lists, nested lists, nulls, form fields) is a 400 or a skip, never an update. The code that applies updates checks for `'update'`, not for the absence of `'skip'`.
  - A row that matched an existing product is never handed to a create, whatever failed around it, in the batch, the one-by-one path and the retry.
  - A retry of a row is applied once however many times the request arrives at the same time; the others answer 409 or the current status.
  - `stock: null` means do not touch. The site is validated at confirm whenever stock is add or replace, also when the preview had no match, and against the database (still active, of the organization, writable): 400 and the preview stays usable. A double confirm still starts one run.
  - The before/after list never shows as changing a row that would fail with the current choice, also past the 100 listed, and it lists rows that change with the current choice before quantity-only ones that do not apply.

### API contract (frozen; the screen is built against it)
- `POST /imports/:jobId/confirm` takes an optional body `{ products?: { existing: 'skip' | 'update'; stock?: 'keep' | 'add' | 'replace'; locationId?: string } }`. Absent = skip. 400 when stock is add/replace with several sites and no locationId, or a site that is not valid; the preview stays usable after a 400.
- `POST /imports/full` = skip.
- `ImportPreviewSheet` of productos gains `existing: ImportExisting | null` (null when no row matches); willCreate and errorCount no longer count those rows. `ImportPreview` gains `existingCount`.
```ts
interface ImportExisting {
  matched: number;         // rows whose product already exists
  withChanges: number;     // at least one written field differs (stock aside)
  withStock: number;       // rows with a written quantity on a tracked product
  // Rows that would fail if updating, first 100, and for which stock choices.
  blocked: { row: number; code: string; message: string; field?: string; choices: ('keep' | 'add' | 'replace')[] }[];
  blockedCount: { keep: number; add: number; replace: number };
  // Rows that would change something with each choice (at the default site when there are several).
  willUpdate: { keep: number; add: number; replace: number };
  newCategories: string[]; // created or reactivated only if updating; first 20
  sites: { id: string; name: string; isDefault: boolean }[]; // writable by the person; one entry = no choice needed
  changes: {               // first 20 rows that change for each site and choice
    row: number; name: string; sku: string;
    fields: { field: string; before: string; after: string }[];
    stock?: { file: number; current: Record<string, number> }; // by site id
    choices: Record<string, ('keep' | 'add' | 'replace')[]>;   // by site id: where the row would change
  }[];
}
```
- Status: every sheet and the job gain `updated` and `unchanged`; `skipped` counts the existing rows left as they are. Notice code `NOT_UPDATED_FIELDS` (kind: ignored).
- New row codes: `MATCH_CONFLICT`, `INACTIVE_PRODUCT`, `DUPLICATE_NAME`, `STOCK_BELOW_RESERVED`, `UNCONFIRMED`. Messages in Spanish, complete.

### Screen
S12. In the productos card: «N productos ya existen» with a two-option choice (Dejarlos como están / Actualizarlos) and, when updating and there are quantities, a three-option choice for the stock with one line each saying when to use it: No tocar el stock · Sumar lo del archivo (llegó mercancía) · Reemplazar por lo del archivo (conteo físico). With several sites, a site selector. Adding warns that importing the same file again adds it again.
  - Before and after of the first rows (field, before → after; stock according to the choice: `12 + 5 = 17`, `12 → 5`), and the rows that would fail.
  - The main button says what it will do: `Crear 61 y actualizar 320`; it is disabled, with the reason, when nothing would change.
  - The result shows created, updated, without changes and left as they were.
  - Real radio groups with legend and keyboard; readable at 360 px; tokens and components that exist.

## Tasks
- [x] T1 S2-S6 S10 — ProductsService.updateBatch with integration tests (Risk: item 1).
- [x] T2 S1-S11 — importer: match, plan, confirm options, status (Risk: items 1 and 3).
- [x] T3 S12 — screen.
- [x] T5 S2 S13 — corrections (Risk: item 1).
- [x] T4 — browser check, timing, independent verification, native review by slice.

## Log
L1. 2026-12-29, user: «Seguimos con fase 4: Y tambine apoyo que no lo tocaria, pero entonces que decida la persona? si sumarlo o reemplazarlo? O que dices tu?». Agent's answer, given before starting: yes, the person decides, with "do not touch" by default.
L2. T1 and T2 done by a worker: 14 + 35 new tests, 1798 passed around them. Found on the way: a plain FOR UPDATE on Product deadlocks with a sale (40P01), so rows are locked FOR NO KEY UPDATE; naming a unique column in SET has the same effect, so the barcode is written apart. T2's tests were written after its code (no RED).
L3. Contract extended before the screen: blocked rows and changes are counted per stock choice, and the categories only an update would create are listed. With several sites the per-choice numbers are those of the default site and the screen says "hasta" for the others.
L4. Browser check on the isolated e2e stack: a price list by SKU or barcode over 62 stored products announced 27 updates and updated 27, 18 with stock added (1 + 5 = 6), cost and tax untouched, a service with a quantity and a row without name refused, 27 PRODUCT_UPDATE and 18 PRODUCT_STOCK_ADJUST audit entries, no overflow at 360 px. `Product.stock` total equals the sum of the site balances.
L5. Measuring with 10,000 stored products found that the preview failed on PostgreSQL ("stack depth limit exceeded"): the catalogue asked for site balances as a relation and Prisma names every product in one condition. Balances and categories are now read by organization, and a test with 10,000 products pins it (it fails with the old query). After that, 5,000 updates with price and stock: preview 2.1 s and 10 queries, run 9.5 s and 381 queries; 5,000 creates 5.5 s and 206 queries.
L6. Independent verification of e0264c1e on PostgreSQL: S3-S5, S7, S9-S12 met (about 2,000 rows of blank and column subsets without a wrong write; 340 scenarios of update and adjustSiteStock identical; concurrent sales, adjustments and transfers lost nothing). Blockers: a malformed confirm body updated products, a batch fallback created a duplicate of an existing product, and parallel retries added stock more than once. See S13.
L7. T5 done: every reproduction failed first and passes now (17 new backend tests, 1 of the screen); imports 433, screen 126. `confirmImport` is asynchronous since it validates the site; `changes[].choices` added to the contract.
L8. Timing again with 28,488 stored products: updating 5,000 took 20.5 s with the same 383 queries. PostgreSQL chose the site index for the balances of a batch and read every balance of the site 50 times. The two reads became one joined to the ids by primary key: 9.1 s, 358 queries, independent of the size of the catalogue. Preview 2.8 s, 9 queries.
L9. Unpublished history rewritten into slices on feat/importer-product-updates, the branch to publish: 0095bb15 products, 3f0511f2 importer, a6d6109f its tests, 61808f67 screen, 532c8429 last correction. feat/importer-upsert and feat/importer-upsert-slices keep earlier histories.
L10. Native review. 0095bb15: found that replacing on a site without a balance row added a concurrent entry instead of replacing it (12 instead of 5, reproduced), corrected and approved (review-a7781a12f700068b). 3f0511f2: NOT reviewed, the reviewer passed the tool's 120 s first-output bound and the tool forbids relaunching it unchanged. 532c8429: approved (review-c4be376b6148687c).
L11. Second independent verification of 1e1a9886, which also read the importer slice critically: the three earlier blockers hold; found that a commit reported late (P2028) was applied again, corrected in 532c8429 with its test. Full suites on 1e1a9886: backend 6207 passed, 214 skipped, frontend 3365, 0 failed, types, lint and build clean; after 532c8429 the imports and update-batch suites (452) and types.
L12. Known and left: P2028 for a transaction that never started also reports rows as unconfirmed (nothing stored); a receipt or transfer that opens a site row at the same instant can get a deadlock error and must be repeated; form-encoded bodies with the literal choice do update; a commit lost while creating reports the stored rows as duplicates.
