---
date: 2026-12-26
layer: "02"
title: Discard pending product lists after sales and transfers
paths:
  - frontend/src/hooks/useSales.ts
  - frontend/src/hooks/useTransfers.ts
tests:
  - frontend/src/hooks/product-stock-freshness.test.ts
---

A product list could still show the old stock after a sale or transfer.
Invalidating the list alone reused a pending first load. A background refresh
of a list closed in the meantime could also finish late and mark old data fresh.

After a successful sale, sale status change, transfer dispatch, receipt or
cancellation, use `invalidateAfterWrite` for the existing `["products"]` key.
The active list refreshes once. An inactive list waits until it is reopened.
