---
date: 2026-12-02
layer: "02"
title: Invalidate the affected organization's report cache after writes
source: "AUDIT-FINDING-017 / GitHub #124"
paths:
  - backend/src/common/services/cache.service.ts
  - backend/src/reports/reports.service.ts
  - backend/src/sales/sales.service.ts
  - backend/src/expenses/expenses.service.ts
tests:
  - backend/src/sales/sales.service.int.spec.ts
  - backend/src/expenses/expenses.service.int.spec.ts
  - backend/src/reports/reports.site-filter.spec.ts
---

Sales cleared every organization's dashboard but left that organization's
financial report stale. Cancelling a sale or changing a reported expense also
left cached results stale. Invalidate by exact organization prefix only after
the relevant write commits. Clear matching in-flight fills as well as stored
results so a read from before invalidation cannot warm a stale entry again.

The cache still lives in each process. The dependency matrix and five-minute
entry lifetime are documented in [Frescura de reportes y dashboard](../referencias/cache-reportes.md).
