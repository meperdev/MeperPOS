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
- [ ] T1 S1 S2 — backend: expire the affected organization's financial overview after a payroll expense commits; preserve the payment contract. Commit pending.
- [ ] T2 S1 S2 S3 S4 S5 S6 — frontend: refresh obligations and affected expense, daily and cash views after payroll writes. Commit pending.

## Log
L1. si continua con lo recomendado
L2. Previous audit: odd/tasks/loan-receipt-freshness.md L6–L7. The fresh-server mock showed seven stale results out of eight; its daily cash assumption was not server evidence. The daily report reads expenses, not raw payroll cash. No payroll group correction hook exists. Four backend installment and correction paths can create expenses.
L3. Keep cash-only writes distinct from completed expenses. No changes to payment processing, amounts, transaction boundaries, access control or cache lifetimes. Validate both layers independently.
