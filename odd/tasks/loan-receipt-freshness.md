# Loan and receipt product list freshness
Branch: fix/loan-receipt-freshness from 3045f88f. Local only.
Checks: real QueryProvider with mocked API; no database or live services.

## Specs
S1. «Corregir los tres y después revisar Nómina» — «Préstamos y Órdenes de compra».
S2. «Trabajar en una rama local nueva, agregar las pruebas de regresión y validar los arreglos. Sin push ni otro PR.»

## Tasks
- [ ] T1 S1 S2 — inline: product lists after loan initiation, completion and purchase order receipt. Commit pending.
- [ ] T2 S1 — payroll review only, after T1. No implementation.

## Log
L1. pushea y arma Pr de esto, luego re tomamos con presramos y ordebes de compra y seguimos el orden que propusiste
L2. «ya meti 450» — PR #450 merged into master (3045f88f), all nine checks passed.
L3. «Corregir los tres y después revisar Nómina» — «Trabajar en una rama local nueva, agregar las pruebas de regresión y validar los arreglos. Sin push ni otro PR.»
L4. Diagnostic probes at 560bb226 (same tree as 3045f88f): 9 stale results in 33 cases. A delayed initial read or closed refetch can show 10 available instead of 7 at initiation, 10 stock instead of 7 at completion, or 10 instead of 13 at receipt. Rejected writes and ordinary collections passed.
