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
- T3 [S3,S4] worker | in_progress | Refresh affected financial reports after expense writes; commit pending.
- T4 [S1-S4] parent | pending | Run final integration checks and record evidence; commit pending.

## Log
L1. perfecto procede
L2. 2026-12-25: Approval follows the three findings above, in order, from the audit at 9cbd895. Original context: «Hola quiero seguir trabajo de debug, optimizacion y eliminacion de codigo muerto o test que no se usan  ya.» Backend test configuration remains deferred; no publishing. Earlier cleanup boundary: 14a3efa..eb6e10a (347 lines), eb6e10a..9cbd895 (239 lines).
L3. T1: RED 3/20 failed, GREEN 20/20; TypeScript, ESLint, log and 26 independent probes passed (including active/inactive, offline and chained saves). Superseded HTTP responses are ignored, not aborted on the wire. 9cbd895..4a89b9c = 156 lines; high / high_risk item 4; granted and approved review-23057699c1997add.
L4. T2: RED 9 failures, GREEN 52/52 and 308 view tests; fixed a missing discountAmount fixture, then tsc and lint passed. Independent probes 49/50: the same unrelated manual-adjustment race exists at baseline. All eight scoped writes passed. 4a89b9c..e6303ee = 199 lines (355 total), high / high_risk item 4; granted and approved review-663d1825a6cec4ba. Suggested slice boundary at e6303ee before reports.
