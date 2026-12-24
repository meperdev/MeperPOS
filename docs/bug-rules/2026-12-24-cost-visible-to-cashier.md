---
date: 2026-12-24
layer: "01+02"
title: Cashiers received product cost and profit in API answers
source: "odd/tasks/ui-mejoras.md S51 (SEC-018)"
paths:
  - backend/src/common/interceptors/cost-visibility.interceptor.ts
  - frontend/src/types/index.ts
  - frontend/src/app/inventory/page.tsx
tests:
  - backend/src/common/interceptors/cost-visibility.http.int.spec.ts
  - backend/src/common/interceptors/cost-visibility.convention.spec.ts
  - backend/src/common/interceptors/cost-visibility.interceptor.spec.ts
  - frontend/src/app/inventory/page.ui.test.tsx
---

Products, sales, customer detail and financed POS answers carried `costPrice`
and `costPriceSnapshot` whatever the role, because each service returned the
rows it read. One global interceptor now copies the answer of a `CASHIER`
session without the fields of `COST_FIELDS`, so a new endpoint is covered
without doing anything; the convention spec fails on an unlisted cost name in
the schema or the code, and on a new controller that writes its own response.
`Product.costPrice` is optional in the frontend: an absent cost prints no
column, no zero and no margin.
