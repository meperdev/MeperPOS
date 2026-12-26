# Product import freshness and retry dispatch
Branch: chore/dead-code-cleanup from f66d083. Local only, ask-on-risk. Forecast 280–400 authored lines, separate backend and frontend slices.
Checks: isolated Jest controller test, Vitest with mocked API and real QueryClient, lint:ci, TypeScript and frontend build.

## Specs
S1. «Al finalizar una importación, los productos nuevos pueden no aparecer en el listado.» Verify the list reflects imported products.
S2. «Al reintentar una fila fallida, una respuesta atrasada puede conservar el listado anterior.» Verify product row retries with delayed reads.
S3. «Incluir el controlador y su prueba aislada (recomendado)» — «Reproducir el error y corregir el enrutamiento si se confirma, sin usar credenciales ni base de datos.»
S4. «Seguir hasta que termine en la misma sesión» — «Mantener el seguimiento al navegar dentro de la aplicación, sin duplicar consultas ni persistir datos al cerrar sesión.»

## Tasks
- [x] T1 S3 — inline, done: controller dispatch and missing-row handling. Commits 5861e0b and 8b7b53d.
- [ ] T2 S1 S2 S4 — inline, in progress: session-bound completion and retry freshness. Commit pending.

## Log
L1. si cobtinua
L2. 2026-12-26: «Incluir el controlador y su prueba aislada (recomendado)»; «Seguir hasta que termine en la misma sesión».
L3. The product-only service returns a promise. A rejected lookup may bypass the multi-sheet fallback. The current importer stops observing status on unmount. No live backend, database or private configuration.
L4. Backend slice f66d083..8b7b53d (112 net diff lines, 118 authored): 5861e0b (high, high_risk, superseded before review) fixed the async miss but confused resolved rows with missing jobs. 8b7b53d preserves the row error. Both failures reproduced. Controller 12/12, isolated probes 10/10, lint:ci 0 errors after formatting correction. Combined review high/high_risk granted, approved review-e1a5155eb037bbdb. R3-001 suggests further lookup error and argument assertions. Separate frontend slice starts at 8b7b53d.
