---
date: 2026-12-26
layer: "02"
title: Expire the financial overview after a payroll expense commits
source: "odd/tasks/payroll-report-freshness.md, T1 (S1, S2)"
pr:
paths:
  - backend/src/payroll/payroll-period-installments.service.ts
  - backend/src/payroll/payroll-group-installments.service.ts
  - backend/src/payroll/payroll-period-installment-correction.service.ts
  - backend/src/payroll/payroll-group-installment-correction.service.ts
  - backend/src/payroll/payroll.module.ts
tests:
  - backend/src/payroll/payroll-period-installments.service.spec.ts
  - backend/src/payroll/payroll-group-installments.service.spec.ts
  - backend/src/payroll/payroll-period-installment-correction.service.spec.ts
  - backend/src/payroll/payroll-group-installment-correction.service.spec.ts
---

A payroll installment or correction that completed a payment wrote an expense
but left the organization's cached financial overview in place, so expenses and
the economic summary stayed stale for up to five minutes.

The four writers now clear that organization's `financial` cache prefix after
their transaction commits, and only when the expense writer reports that it
created an expense. A partial payment, a completion without an expense and a
failed transaction keep the cached entry.
