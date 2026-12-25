---
date: 2026-12-23
layer: "02"
title: Cash by method counted the bill handed over, not the money that stayed
source: "S49.1 in odd/tasks/ui-mejoras.md"
pr:
paths:
  - backend/src/reports/reports.service.ts
tests:
  - backend/src/reports/money-by-method.int.spec.ts
---

`Payment` rows keep what the customer handed over and `Sale.change` what went
back, but the cash flow (also in the economic export) and sales by method
(reports and dashboard) summed the rows alone. Every sale paid with a bill
larger than its total overstated cash. Past periods now read lower, and that is
the right figure; receipts and stored rows do not change.

Both reports now take the change off the cash rows their own filters select:
once per sale, never more than that sale's cash. Any new sum of `Payment` rows
must do the same.
