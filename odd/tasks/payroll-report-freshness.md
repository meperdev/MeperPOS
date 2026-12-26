# Payroll report freshness
Branch: fix/loan-receipt-freshness from 3fb3bce7. Local only; no push or PR.
Use isolated tests with mocks, no real servers or databases.

## Specs
S1. «si continua con lo recomendado» — «corregir Nómina tanto en frontend como en backend».
S2. «Pago completo de nómina» — «No se actualizan los gastos, el resumen económico ni el flujo de caja.»
S3. «Abono parcial» — «El flujo de caja conserva el importe anterior.»
S4. «Devolución de dinero» — «El flujo de caja no refleja la devolución.»
S5. «Creación de un período» — «Una consulta atrasada puede ocultar la nueva obligación.»
S6. «Reporte diario» — «Permanece desactualizado mientras está abierto.»

## Tasks
- [x] T1 S1 S2 — backend: expire the affected organization's financial overview after a payroll expense commits; preserve the payment contract. Commit 539af453.
- [x] T2 S1 S2 S3 S4 S5 S6 — frontend: refresh obligations and affected expense, daily and cash views after payroll writes. Commit f0432845.

## Log
L1. si continua con lo recomendado
L2. Previous audit: odd/tasks/loan-receipt-freshness.md L6–L7. The fresh-server mock showed seven stale results out of eight; its daily cash assumption was not server evidence. The daily report reads expenses, not raw payroll cash. No payroll group correction hook exists. Four backend installment and correction paths can create expenses.
L3. Keep cash-only writes distinct from completed expenses. No changes to payment processing, amounts, transaction boundaries, access control or cache lifetimes. Validate both layers independently.
L4. 3fb3bce7..539af453 (360 changed lines). RED: four stale cache failures and two module DI failures. GREEN: 232/232 isolated service/controller tests, Nest build and lint:ci passed. Independent 16/16 checks including real ReportsService and CacheService with mocked Prisma, late fills and tenant isolation (9/16 baseline). Native review-8a28e01d2a25250e approved, R3-001: reader/writer probe is temporary. No real DB/HTTP or general backend suite. Global tsc --noEmit exits 2 with the same 43 errors as 3fb3bce7; output byte-identical.
L5. «COntinua» — «Comparar solo código y configuración TypeScript (recomendado)». Base comparison restricted to versioned TypeScript sources and public compilation inputs.
L6. 539af453..f0432845 (379 changed lines). Initial RED harness timed out waiting before release, then 24 expected failures on base. GREEN: 49/49 targeted, 3178/3178 frontend, tsc, build, lint:ci (two existing warnings), 63 bug rules. Independent 78/78 vs 34/78 baseline after checking settled data, including monthly summaries; two extra pending-refetch cases passed. Native review-7fef7b7e171a8901 approved.
L7. Cash-only writes do not refresh expense reports. The frontend conservatively refreshes expenses on COMPLETED even if expense generation is off (no flag in response). Backend clears only on created after successful commit, in this process. No cross-instance invalidation or lost response recovery. Local only.
