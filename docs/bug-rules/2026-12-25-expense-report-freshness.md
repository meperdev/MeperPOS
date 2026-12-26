---
date: 2026-12-25
layer: "02"
title: Expense writes must invalidate the financial reports they change
paths:
  - frontend/src/hooks/useExpenses.ts
  - frontend/src/hooks/useReports.ts
  - frontend/src/components/expenses/ExpenseFormModal.tsx
tests:
  - frontend/src/hooks/expense-report-freshness.test.ts
---

A report range viewed within the 60-second staleTime kept its old economic and
cash figures after an expense was registered or a payment added, because expense
writes refreshed only the expense queries. `invalidateExpenseData` now takes the
kind of write and passes the matching report filters to `invalidateAfterWrite`:
create and duplicate change the overview and cash, edit and delete only the
overview, an added payment only cash. Receipt uploads, taxonomy changes and
rejected writes leave the reports cached, as do the inventory and sales reports.
The test re-opens viewed ranges on the app's own `QueryProvider`, through the
hooks and the expense form. A new write of expense money still has to name its
kind and add a row to that test.
