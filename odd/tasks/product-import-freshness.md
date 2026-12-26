# Product import freshness and retry dispatch
Branch: chore/dead-code-cleanup from f66d083. Local only, ask-on-risk. Forecast 280–400 authored lines, separate backend and frontend slices.
Checks: isolated Jest controller test, Vitest with mocked API and real QueryClient, lint:ci, TypeScript and frontend build.

## Specs
S1. «Al finalizar una importación, los productos nuevos pueden no aparecer en el listado.» Verify the list reflects imported products.
S2. «Al reintentar una fila fallida, una respuesta atrasada puede conservar el listado anterior.» Verify product row retries with delayed reads.
S3. «Incluir el controlador y su prueba aislada (recomendado)» — «Reproducir el error y corregir el enrutamiento si se confirma, sin usar credenciales ni base de datos.»
S4. «Seguir hasta que termine en la misma sesión» — «Mantener el seguimiento al navegar dentro de la aplicación, sin duplicar consultas ni persistir datos al cerrar sesión.»
S5. «si, corrige la limpieza de cache» — «Sí, limpiar ambas cachés (recomendado)» — «Eliminar también los resultados de las operaciones de importación anteriores, sin borrar las de otros módulos.»

## Tasks
- [x] T1 S3 — inline, done: controller dispatch and missing-row handling. Commits 5861e0b and 8b7b53d.
- [x] T2 S1 S2 S4 S5 — inline, done: 31469aa (session and freshness), 7095241 (both import caches on scope changes).

## Log
L1. si cobtinua
L2. 2026-12-26: «Incluir el controlador y su prueba aislada (recomendado)»; «Seguir hasta que termine en la misma sesión».
L3. The product-only service returns a promise. A rejected lookup may bypass the multi-sheet fallback. The current importer stops observing status on unmount. No live backend, database or private configuration.
L4. Backend slice f66d083..8b7b53d (112 net diff lines, 118 authored): 5861e0b (high, high_risk, superseded before review) fixed the async miss but confused resolved rows with missing jobs. 8b7b53d preserves the row error. Both failures reproduced. Controller 12/12, isolated probes 10/10, lint:ci 0 errors after formatting correction. Combined review high/high_risk granted, approved review-e1a5155eb037bbdb. R3-001 suggests further lookup error and argument assertions. Separate frontend slice starts at 8b7b53d.
L5. Frontend slice 8b7b53d..31469aa (384 authored, 502 cumulative): terminal and retry lists, page navigation and logout failures reproduced. Hook/page 28/28; frontend 2478/2478 (60.56 s), tsc and build passed; lint passed after correcting test wrappers, two existing warnings. High/high_risk review granted, approved review-a8625ff1ff0d98e6. Follow-ups: first non-404 status failure may stall, product-only coverage, partial rows on job loss.
L6. Independent verifier ran the same 28 tests successfully. Additional probes timed out after 30 s and the background evidence was unavailable after scratch removal. No independent verdict on S1/S2/S4. Do not retry automatically. Remaining cases: terminal/retry counts with delayed status and lists, single poll chain on navigation, logout and organization scope with real auth and mocked network. No browser or live backend.
L7. 2026-12-26: «Sí, verificar solo lo pendiente (recomendado)» — «Un intento acotado sobre 31469aa para confirmar actualización, reintentos y navegación con la sesión real del frontend y API simulada, sin base de datos.»
L8. Independent probes on 31469aa: Vitest exit 1, 14/15 (12.46 s), real AuthProvider, QueryClient, ImportProvider and import page with mocked API/router/toast. S1/S2 passed including late status and closed lists. S4 one polling chain and logout cleanup passed. SuperAdmin scope change left one import cache entry with data even though visible state cleared and polling stopped; storage check not reached. Old-job status reads during transition: 1 logout, 2 organization or SuperAdmin switch. Cause not established. No further run or corrective edits authorized by L7. First non-404 status failure and browser/live server checks unverified.
L9. 2026-12-26: «si, corrige la limpieza de cache». Separate cleanup slice from d74c502 (passive, review not due); retain the prior evidence for the other import flows.
L10. 2026-12-26: «Sí, limpiar ambas cachés (recomendado)» — «Eliminar también los resultados de las operaciones de importación anteriores, sin borrar las de otros módulos.» Query-only checks: SuperAdmin same-tab and cross-tab, late reads and logout cleanup passed; 16/19 independent checks passed. Three failures for extra transition reads on regular logout and select-org also existed on the base; query cache clean in those cases. Mutation results were still retained.
L11. Slice d74c502..7095241 (160 changed lines): bind status reads to the original SuperAdmin scope and remove the retired query on key change. reset() removes upload and retry mutations for this mode only. Both regression tests failed on d74c502 and passed on 7095241. Independent checks 12/12 including late success/failure, new jobs and unrelated mutations. Scope-change cache failure in L8 resolved; unrelated transition reads in L10 not addressed.
L12. Final frontend suite 2480/2480 (60.28 s), build, lint:ci (two prior warnings), TypeScript and bug-rule check passed. Earlier combined command exceeded 30 s after 238 tests; TypeScript passed separately. High/high_risk review granted and approved review-120a6770fb55c5b3. Query and mutation checks used jsdom with mocked API, not a browser or live backend.
