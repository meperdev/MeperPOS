---
date: 2026-12-26
layer: "02"
title: Refresh expense, daily and cash views after payroll writes
paths:
  - frontend/src/hooks/usePayroll.ts
tests:
  - frontend/src/hooks/payroll-freshness.test.tsx
---

Every payroll write refreshed only the obligation list. Expenses, the economic
overview, the daily report and cash flow kept their figures, and a first
obligation read still pending could land afterwards and hide the new one.

Installments and period corrections answer a `status`. `COMPLETED` may have
written an expense: use `invalidateExpenseData(client, "create")` and refresh
the daily report. `PENDING` moves only cash, as a cash return does:
`CASH_FLOW_FILTERS`. New periods, groups and replacement payments move only
obligations. Cancel pending obligation reads before invalidating, and keep the
mutation waiting for the new list.
