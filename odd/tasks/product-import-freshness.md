# Product import freshness and retry dispatch
Branch: chore/dead-code-cleanup from f66d083. Local only, ask-on-risk. Forecast 280–400 authored lines, separate backend and frontend slices.
Checks: isolated Jest controller test, Vitest with mocked API and real QueryClient, lint:ci, TypeScript and frontend build.

## Specs
S1. «Al finalizar una importación, los productos nuevos pueden no aparecer en el listado.» Verify the list reflects imported products.
S2. «Al reintentar una fila fallida, una respuesta atrasada puede conservar el listado anterior.» Verify product row retries with delayed reads.
S3. «Incluir el controlador y su prueba aislada (recomendado)» — «Reproducir el error y corregir el enrutamiento si se confirma, sin usar credenciales ni base de datos.»
S4. «Seguir hasta que termine en la misma sesión» — «Mantener el seguimiento al navegar dentro de la aplicación, sin duplicar consultas ni persistir datos al cerrar sesión.»

## Tasks
- [ ] T1 S3 — inline, in progress: reproduce and correct controller dispatch. Commit pending.
- [ ] T2 S1 S2 S4 — inline, pending: session-bound completion and retry freshness. Commit pending.

## Log
L1. si cobtinua
L2. 2026-12-26: «Incluir el controlador y su prueba aislada (recomendado)»; «Seguir hasta que termine en la misma sesión».
L3. The product-only service returns a promise. A rejected lookup may bypass the multi-sheet fallback. The current importer stops observing status on unmount. No live backend, database or private configuration.
