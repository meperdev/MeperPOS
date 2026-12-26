# React Query freshness after mutations
Branch: chore/dead-code-cleanup from 9cbd895. Delivery: ask-on-risk, local commits only; estimate 350–500 changed lines.
Checks: frontend Vitest with real QueryClient and mocked API, ESLint, TypeScript and Next.js build.

## Specs
S1. «Gastos: pérdida de sincronización durante la carga» — a successful save during a first request must not leave the pre-save snapshot visible. Check delayed first loads and the single refresh of an already loaded summary.
S2. «Inventario: stock desactualizado por sede» — check «Ventas y anulaciones», «Transferencias», «Recepción de órdenes de compra» and «Préstamos que afectan existencias» against recently viewed per-site balances.
S3. «Reportes: valores económicos desactualizados» — «Al registrar un gasto o realizar un pago» refresh the affected economic figures when returning to the same date range.
S4. «actualizar selectivamente los datos afectados por cada operación» — keep the 60-second freshness policy and existing request optimizations. Reproduce each regression before changing behavior, then verify affected flows.

## Tasks
- T1 [S1,S4] worker | done | Protect first-load expense reads; 4a89b9c.
- T2 [S2,S4] worker | done | Refresh stock by site after stock changes; e6303ee.
- T3 [S3,S4] worker | done | Refresh affected financial reports after expense writes; 8c8129e.
- T4 [S1-S4] parent | done | Integration check and dashboard mock fix; 20bace0.

## Log
L1. perfecto procede
L2. 2026-12-25: Approval follows the three findings above, in order, from the audit at 9cbd895. Original context: «Hola quiero seguir trabajo de debug, optimizacion y eliminacion de codigo muerto o test que no se usan  ya.» Backend test configuration remains deferred; no publishing. Earlier cleanup boundary: 14a3efa..eb6e10a (347 lines), eb6e10a..9cbd895 (239 lines).
L3. T1: RED 3/20 failed, GREEN 20/20; TypeScript, ESLint, log and 26 independent probes passed (including active/inactive, offline and chained saves). Superseded HTTP responses are ignored, not aborted on the wire. 9cbd895..4a89b9c = 156 lines; high / high_risk item 4; granted and approved review-23057699c1997add.
L4. T2: RED 9 failures, GREEN 52/52 and 308 view tests; fixed a missing discountAmount fixture, then tsc and lint passed. Independent probes 49/50: the same unrelated manual-adjustment race exists at baseline. All eight scoped writes passed. 4a89b9c..e6303ee = 199 lines (355 total), high / high_risk item 4; granted and approved review-663d1825a6cec4ba. Suggested slice boundary at e6303ee before reports.
L5. T3: RED 10 failures, GREEN 61/61; independent 8/8, lint and types passed after test-only wait and URL cleanup. e6303ee..8c8129e = 434 lines (362 for paired regression tests; 789 total), standalone review slice, high / high_risk item 3; granted and approved review-f1e845153b6f8b54. Payroll was not in the expense flows reviewed.
L6. T4: Next.js build passed. First suite run: dashboard skeleton failed to import real report filters (231/232 files). Preserved the actual exports with a partial mock; no assertion changes. 20 focused checks, tsc, file lint, then full Vitest passed: 2455/2455 in 232 files (59.43 s). Project lint: 0 errors, 2 existing warnings (ImageUpload and api.ts). Bug log 42 entries OK. 8c8129e..20bace0: 3 lines, medium / under_budget, review not due. Keep the test with the reports delivery slice. No browser or live backend verification. No push or PR.
