---
date: 2026-12-23
layer: "02"
title: Purchase order lines showed their total with extra digits
source: "UI review of the purchase order detail (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/app/purchase-orders/[id]/page.tsx
tests:
  - frontend/src/app/purchase-orders/[id]/page.behavior.test.tsx
---

The detail added `subtotal + taxAmount` as they arrive. Prisma sends `Decimal`
columns as text, so the sum joined the digits: 24 units at $ 3.800 read
$ 912.000 instead of $ 91.200. The order total, stock and stored data were right.

Both values now go through `toFiniteNumber`, and the test uses the text the API
sends, which the numeric fixtures had hidden.
