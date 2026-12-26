---
date: 2026-12-25
layer: "02"
title: Stock-changing writes must invalidate the per-site balances
paths:
  - frontend/src/hooks/useProductStock.ts
  - frontend/src/hooks/useSales.ts
  - frontend/src/hooks/useTransfers.ts
  - frontend/src/hooks/usePurchaseOrders.ts
  - frontend/src/hooks/useLoans.ts
tests:
  - frontend/src/hooks/product-stock-freshness.test.ts
---

A recently viewed product kept its old per-site balances for the 60-second
staleTime after a sale, a sale status change, a transfer dispatch, receipt or
cancellation, a purchase order receipt, or a POS loan initiation or completion.
Those mutations refreshed the catalogue but not the `product-stock` queries;
only manual adjustments did. Each now passes the `PRODUCT_STOCK_QUERY_KEY`
prefix to `invalidateAfterWrite`, because not all of them name the products they
moved, and a first read still pending is discarded. Writes that move no stock
(loan collection, other purchase order changes) leave the balances cached. The
test closes and re-opens the balances on the app's own `QueryProvider`. A new
stock-changing mutation still has to add the call and a row to that test.
