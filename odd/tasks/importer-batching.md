# Importer speed (phase 3)
Branch: feat/importer-batching, stacked on feat/importer-transparency-slices. Worktree MeperPOS-worktrees/importador-cortes. No push, PR or merge without the user.
Checks, ONE AT A TIME and always through /tmp/importer-phase2/capped.sh (memory cap, one heavy command at a time; see L2). backend/: `npm run test -- --maxWorkers=2 --testPathPatterns='imports|products|customers|suppliers|permission-matrix'`, `npx tsc --noEmit -p tsconfig.json`, `npx eslint --quiet <changed files>`. frontend/: `npx vitest run --maxWorkers=2 src/components/imports "src/app/settings/(data)" src/hooks/useImport.test.ts`.

## Specs
From the approved plan: «Velocidad: grabación en lotes, progreso liviano y trabajos persistentes.» and «No quiero un importador lento o mal oiptimizado.»

S1. Products, customers and suppliers are written in batches of 200 rows, so the number of queries depends on the number of batches and not of rows (today about 11 per product, one transaction each). Users stay one by one (few rows; the cost is the password hash). A customer with a plate still adds the queries of its vehicle.
S2. A batch keeps every rule of the single create: tenant check of the category, tax/type/tracksStock/stock/promotion normalisation, plan quota re-checked under the organization lock inside the same transaction, the site balance opened by the database trigger, the initial-stock movement on the default site, the plate and its vehicle. The rules have one implementation shared by `create` and the batch; nothing is copied.
S3. Partial success as today: one bad row never drops its neighbours. A batch is all or nothing; when it fails, its rows are created one by one through `create`, so each failing row reports exactly the error it reports today and the rest are saved. Never a duplicate, never a row counted twice.
S4. What the preview already foresees (barcode in the database, email registered, ADMIN by a non-owner) is refused before writing, with the same code and message, so a file full of known barcodes does not fall into the one-by-one path. A refused row no longer creates its category, in the run and in the preview alike.
S5. `POST /products`, `/customers` and `/suppliers` keep their exact behavior.
S6. Light progress: while a job runs, the status carries counters and no row errors; when it ends it carries every error once (today each error travels twice, every second). The screen polls every 2 seconds and still shows the error counters while running.
S7. When a job ends, the parsed file (which can hold passwords) leaves memory; row retry keeps working.

S8. Every row of a batch is listed exactly once across the pages of the products, customers and inventory movements lists, although a batch shares one creation time.

## Tasks
- [x] T1 S1-S5 — batch creation (Risk: item 1 stored data, item 3 shared create code). cb227a12.
- [x] T2 S6 S7 — light status and memory. 15468f55.
- [x] T4 S8 — id as the tiebreaker of the lists paged by creation time.
- [x] T3 — measured before/after on a real PostgreSQL, independent verification, native review.

## Log
L1. 2026-12-28, user: «SI, pero por que te estas tabando? muchos procesos fallidos. MIra bien que y continua», answering «Lo que sigue es la fase 3, velocidad: grabar en lotes en vez de unas 11 consultas por producto. ¿Arranco con esa?».
L2. Cause of the failed processes: the kernel OOM killer (20:42 and 21:41), 12 GB without swap, full jest runs in parallel with other heavy work inside the shell service. Since then one capped heavy command at a time.
L3. Persistent jobs are left out unless the user asks: with batches a full file takes seconds, a restart loses only the progress view (saved rows stay, and importing the file again reports them as duplicates), and persisting would add a migration and store personal data and passwords.
L4. Measured with the real services on the isolated e2e PostgreSQL (same machine, tmpfs), one file with 5,000 products and 1,000 customers, PRO plan:
  | | before (feat/importer-transparency-slices) | after |
  |---|---|---|
  | products | 291.2 s, 59,870 queries | 5.5 s, 235 queries |
  | whole job | 318.4 s, 65,874 queries | 5.9 s, 263 queries |
  | preview | 1.8 s, 9 queries | 2.3 s, 9 queries |
  Both stored 5,000 products, 122,500 units, 4,900 movements adding 122,500 and 5,000 site balances adding 122,500. Each query also pays the network round trip in production, so the gap there is wider.
L5. Independent verification of e861e399 (old and new code on PostgreSQL, same mixed file in two organizations, clashes, quota, concurrent imports): S2-S7 met, 37 create cases identical. It found that rows of a batch share `createdAt`, so paging products and customers repeated some and hid others (450 products, 340 distinct at 10 per page). Reproduced (192 of 200) and fixed with S8.
L6. Final: backend 6136 passed, 214 skipped, frontend 3340 passed, 0 failed, both type checks clean; no frontend build in this phase. Native review of 82cf1614..2a1b56ff approved (review-6abf74277596d714). Non-blocking follow-ups: a PostgreSQL test for the suppliers batch; customers with plates still cost about one query each inside the batch transaction.
