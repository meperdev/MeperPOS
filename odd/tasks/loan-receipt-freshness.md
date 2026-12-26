# Loan and receipt product list freshness
Branch: fix/loan-receipt-freshness from 3045f88f. Local only.
Checks: real QueryProvider with mocked API; no database or live services.

## Specs
S1. «Corregir los tres y después revisar Nómina» — «Préstamos y Órdenes de compra».
S2. «Trabajar en una rama local nueva, agregar las pruebas de regresión y validar los arreglos. Sin push ni otro PR.»

## Tasks
- [x] T1 S1 S2 — inline: product lists after loan initiation, completion and purchase order receipt. Commit b7ee546.
- [x] T2 S1 — payroll diagnosis only. Findings below, no payroll implementation.

## Log
L1. pushea y arma Pr de esto, luego re tomamos con presramos y ordebes de compra y seguimos el orden que propusiste
L2. «ya meti 450» — PR #450 merged into master (3045f88f), all nine checks passed.
L3. «Corregir los tres y después revisar Nómina» — «Trabajar en una rama local nueva, agregar las pruebas de regresión y validar los arreglos. Sin push ni otro PR.»
L4. Diagnostic probes at 560bb226 (same tree as 3045f88f): 9 stale results in 33 cases. A delayed initial read or closed refetch can show 10 available instead of 7 at initiation, 10 stock instead of 7 at completion, or 10 instead of 13 at receipt. Rejected writes and ordinary collections passed.
L5. 3045f88f..b7ee546 (71 changed lines). RED: 3/21 failed (expected 2, received 5). GREEN: 43/43 focused, 3136/3136 frontend, build, tsc, lint:ci (two existing warnings) and 61 bug rules passed. Independent mocked API probes: 116/140 baseline, 140/140 fixed. Loan collections and non-receipt order actions unchanged. Verifier tsc initially timed out, passed separately; parent lint verified. High-risk review-3baec1bab946ec50 approved. Local only.
L6. Payroll review at b7ee546: the first temporary probe timed out waiting for the save before releasing the read. With that sequence corrected, 7 of 8 cases exposed stale frontend data (exit 1). Under a mocked API, completion with an expense left cash, economic overview, expense list and monthly summary stale, including on prompt remount. Partial payment and cash return left cash stale. The daily report refreshed only on remount. After creating a period, a pending initial obligations GET returned 0 instead of 1; the settled control passed.
L7. Static only: ReportsService.getFinancialOverview uses CacheService (default five minutes). No financial cache clear found in payroll. Backend behavior, actual daily amounts and group, correction and replacement paths were not tested. No database, live services or payroll changes.
