# Product images in bulk (phase 5)
Branch: feat/importer-images from master 8aa87c4d (phases 1 to 4 merged in PR 453). Worktree MeperPOS-worktrees/importador-cortes. No push, PR or merge without the user.
Checks, one at a time through /tmp/importer-phase2/capped.sh (12 GB host without swap): backend/ `npx jest --maxWorkers=2 --testPathPatterns='products|imports|cloudinary|permission-matrix'`, `npx tsc --noEmit -p tsconfig.json`, `npx eslint --quiet <changed>`; frontend/ `npx vitest run --maxWorkers=2 <changed areas>`, `npx tsc --noEmit`.

## Specs
From the approved plan: «ZIP con fotos nombradas por SKU o código de barras: la mejor para volumen; también sirve para productos ya creados», «Columna con URL: la más simple; hay que bloquear direcciones internas y copiar la foto a Cloudinary», «Haría ZIP y URL, en una fase posterior a crear los productos, para que las fotos no frenen la carga».

S1. Photos by name. The person picks a ZIP, several photos or a folder. Each file is matched by its name without extension: SKU (exact, else ignoring only case) or barcode, the rule of the importer (`ProductCatalog.match`), in the person's organization and only active products. Folders inside the ZIP are ignored for the name. Never a guess: `ACE-001 (1)` or `ACE-001_2` do not match `ACE-001`.
S2. Before uploading, a review: how many match, which do not and why (no product, deactivated, two photos for one product: the first by name is used, not an image, unreadable), and which products already have a photo. Default: **only products without a photo**; option: **replace the existing ones**. Nothing is sent before confirming.
S3. The ZIP is opened in the browser and never reaches the server. Each photo is reduced there to at most 1600 px on its longest side, keeping its orientation and never enlarged, and sent in groups of at most 10 files and 4 MB. A photo the browser cannot read (HEIC in Chrome) is reported with its name and what to do. Limits: 5,000 photos, 500 MB of ZIP, 25 MB per photo before reducing; entries are read one at a time, never the whole archive decompressed in memory.
S4. Progress with counts, a way to stop, and a result with what was saved, skipped and failed. The failed ones can be tried again without choosing the files again. Leaving the page while uploading warns.
S5. The server trusts nothing from the browser: at most 10 files of 5 MB per request, limits enforced while receiving, content checked by its bytes (jpg, png, webp, gif), product ids of the organization and active, ADMIN only. Without the replace option a product that already has a photo is never touched, also when it got one meanwhile.
S6. Storage. Cloudinary, one new asset per upload at `products/<organizationId>/<productId>/<random>`, never overwritten, so two uploads at once cannot mix their photos. Once the product points at its new photo, the one it replaced is deleted; an upload whose product did not take it (skipped, gone, failed write) deletes its own. Only assets under that product's own path are ever deleted, never one derived from another address; a delete that fails is only logged. A failed upload is an error of that photo, never a local file: the local fallback of `CloudinaryService` is not used here. Without Cloudinary configured the feature answers 503 with a clear message.
S7. Only the photo of the product changes: `imageUrl`, `version`, `updatedAt`, plus the audit entry PUT leaves (`PRODUCT_UPDATE`). No other column, barcode included.
S8. URL column. Productos accepts `Imagen` (imagen|foto|url_imagen|url_de_imagen|imagen_url|image|image_url|link_imagen|enlace_imagen) in creates and updates, in the template and its instructions. The value must be an `https://` address with a public host name: no other scheme, no credentials, no IP address, no localhost or internal names, at most 2,048 characters. A bad one is reported as a photo error and does not stop the row.
S9. Our server never requests that address: Cloudinary fetches it (no SSRF from us), and only a strictly validated URL is ever handed to the SDK, which would read any other text as a local path.
S10. The rows do not wait for the photos. They run after the rows are saved, 5 at a time, with their own progress in the job status; the rows' result and errors are shown meanwhile. A photo that fails names its row and reason and can be tried again. Existing products follow the choice of S2, asked in the import preview when it applies (default: only those without a photo). A job with work running does not expire.
S11. What exists keeps working the same: the product form's upload, expenses, logos.

S13. Corrections of the independent verification: S6 as above; answers of the upload and match routes are always Spanish with the right status (wrong field, too long field, malformed multipart, validation, too many names); `match` takes at most 200 names; a ZIP written with `\\` as separator is read like one with `/`; when a product has a photo the browser may not read (HEIC, HEIF) and another one, the other is used.

### API contract (frozen)
- `POST /products/images/match` ADMIN, body `{ names: string[] }` (1 to 200, each up to 255) -> 200 `{ results: ImageMatch[] }`, same order.
```ts
type ImageMatch =
  | { name: string; product: { id: string; name: string; sku: string; hasImage: boolean } }
  | { name: string; reason: 'NOT_FOUND' | 'INACTIVE' | 'AMBIGUOUS'; message: string }; // Spanish, complete
```
- `POST /products/images` ADMIN, multipart: `files` (1 to 10), `productIds` (JSON array of the same length and order), `replace` ('true' | 'false', default false) -> 200 `{ results: { productId: string; status: 'saved' | 'skipped' | 'failed'; imageUrl?: string; message?: string }[] }`, one per file. 400 malformed, 413 too large, 415 or a failed item when the bytes are not an image, 503 when not configured.
- Import: `ImportPreviewSheet` gains `newImages: number` (rows to create with a valid address). `ConfirmImport.products` gains `images?: 'missing' | 'replace'` (default missing). `ImportExisting` gains `withImage: { total: number; alreadyHave: number }` (rows with a valid address). Status gains `images: null | { status: 'RUNNING' | 'COMPLETED'; total: number; saved: number; skipped: number; failed: number; errors: { row: number; message: string }[] }` (first 100 errors), and `POST /imports/:jobId/retry-images` ADMIN -> the status, running the failed ones again; 409 while they run. The screen keeps polling while `images.status` is RUNNING.

### Screen
S12. Administración > Importar y exportar gets a card «Fotos de productos» next to the file import: choose (ZIP, photos or folder, also by dropping), review, confirm, progress, result. The import preview and result show the photos of the URL column in the productos card. Existing components, Spanish sentence case, keyboard and screen reader, 360 px.

## Tasks
- [x] T1 S1 S5 S6 S7 S11 — backend: match and upload routes, strict storage (Risk: items 1 and 2).
- [x] T2 S8 S9 S10 — backend: URL column and its phase in the job (Risk: items 1 and 2).
- [x] T3 S1-S4 S12 — screen: photos by name.
- [x] T4 S8 S10 S12 — screen: photos of the import.
- [x] T6 S6 S13 — corrections (Risk: items 1 and 2).
- [x] T5 — browser check against a fake Cloudinary, timing, independent verification, native review by slice.

## Log
L1. 2026-12-29, user: «Ya quedó mergeado también», answering «¿Arranco con esa ahora, sobre esta misma rama, o esperamos a que fusiones el PR? Yo esperaría: el PR ya es grande, y así las imágenes van en uno chico aparte».
L2. Why the ZIP is opened in the browser: the server buffers uploads in memory and its limits are unknown, a proxy in front may refuse large bodies, and reducing first makes a 4 MB phone photo about 200 KB. It also allows picking loose photos. Needs one small dependency in the frontend (fflate), already present in the lockfile through others.
L3. Seen and left out, reported to the user: `PUT /products/:id` without a barcode erases it; the product form's upload saves a broken local path when Cloudinary fails; `POST /products/:id/upload` can delete an asset derived from any address.
L4. T1 to T4 by workers, RED observed except in the pure photo logic (written with its tests). The ZIP index is read by our own code and each entry inflated with fflate, so one photo is in memory at a time. `newImages` and the exposed Retry-After header were added afterwards.
L5. Browser check on the isolated e2e stack with a fake Cloudinary (temporary, not committed): 321 products created with 12 addresses, 10 photos saved, one broken and one http:// reported, the http:// one never sent; then a 95 MB ZIP of 3000x2000 photos: review in 1.1 s, 307 to upload, 306 saved in 56 s in 31 requests, never more than 5 at once at Cloudinary. A 4000x3000 photo with EXIF rotation arrived as 1200x1600; the others as 1600x1067, about 200 KB. `ÑANDÚ-1`, barcodes and case matched; `REP-016 (1)`, HEIC, txt, macOS files, a fake jpg and a second photo of a product were reported or left out. Prices, stock and barcodes unchanged; 316 PRODUCT_UPDATE entries. No overflow at 360 px. Not tried against the real Cloudinary.
L6. Independent verification of 2bf96c84: S1-S4 and S6-S12 met, with hostile addresses, archives and uploads, and whole-row comparisons. S5 unmet: with one asset per product, two uploads at once left the product pointing at the first photo with the bytes of the second. See S6 and S13.
L7. T6 done. Unpublished history rewritten into slices with the same final tree on feat/product-photos, the branch to publish: bd90a819 photos by name (backend), 46d819df address column (backend), 4d7078e9 photos screen, 6410ac66 photos of an import. Full suites on that tree: backend 6326 passed, 214 skipped, frontend 3435 passed, 0 failed, types, both lints and the smoke (11) clean. The storage correction was not tried again in a browser, nor anything against the real Cloudinary.
