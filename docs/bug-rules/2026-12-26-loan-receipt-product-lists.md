---
date: 2026-12-26
layer: "02"
title: Discard pending product lists after POS loans and purchase receipts
paths:
  - frontend/src/hooks/useLoans.ts
  - frontend/src/hooks/usePurchaseOrders.ts
tests:
  - frontend/src/hooks/product-stock-freshness.test.ts
---

A first load or a refresh of a closed list could finish after a write and
mark the previous catalogue fresh. Loan initiation reserves units, completion
consumes reserved stock, and receiving a purchase adds stock.

Use `invalidateAfterWrite` on the existing `["products"]` key after those
writes succeed. Refresh active lists once and inactive ones on reopening.
Do not apply this cancellation to loan collections or other order actions.
