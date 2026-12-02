---
date: 2026-12-02
layer: "02"
title: Recover the original POS sale before repricing an uncertain checkout
source: "Medium-severity sales/stock audit, follow-up to PR #427 (S16)"
pr: 427
paths:
  - frontend/src/app/pos/page.tsx
tests:
  - frontend/src/app/pos/page.behavior.test.tsx
  - e2e/tests/pos-checkout-replay.spec.ts
---

The server can commit a sale even when its response never reaches the POS.
Refreshing a promotion before retrying changed the amount charged to a card
and the amount of a percentage line discount. The browser could then generate
a new request key and turn the retry into a second sale.

The open POS cart retains the exact submitted body and key while the outcome
is unknown. Retrying checks that attempt before repricing, changing tender,
or creating a new checkout. The existing server replay returns the committed
sale before price or stock validation for a new write. A success clears the
attempt; a definitive rejection of the first request still allows the cashier
to correct the cart. During recovery, `409 SALE_PRICE_CHANGED` means the server
found no sale to replay and reached the price precondition. It releases the
attempt and requires confirmation at the current price. A rejection before the
replay lookup does not establish what happened to the original request.

The end-to-end regression lets a real sale commit, drops just the browser
response, changes the product's promotion, and checks the original receipt,
one persisted sale, and no second stock deduction. Recovery here is for the
same mounted POS workspace; it does not persist the cart across a page reload.
