---
date: 2026-12-01
layer: "01+02"
title: Direct POS checkout must confirm the current catalog price before charging
source: "Medium-severity sales/stock audit, round 2 (S7)"
paths:
  - frontend/src/app/pos/page.tsx
  - backend/src/sales/dto/sales.dto.ts
  - backend/src/sales/sale-pricing.ts
  - backend/src/sales/sales.service.ts
tests:
  - frontend/src/app/pos/page.behavior.test.tsx
  - backend/src/sales/dto/sales.dto.spec.ts
  - backend/src/sales/sales.service.payments.spec.ts
  - backend/src/sales/sales.service.int.spec.ts
  - backend/src/loans/loans.boundary.spec.ts
---

A live cart kept the price from when a product was added. Starting or ending a
promotion could leave the cashier confirming one amount while the server priced
the sale at another.

Direct checkout reads current catalog prices before opening payment, without
replacing the active site's stock balance. If an effective price changed, the
POS updates the price and line discount, discards stale tenders, and requires
another checkout click. An unavailable catalog read leaves the cart in place
and does not open payment. On mobile, a price conflict returns to the cart.

`POST /api/sales` accepts optional `items[].expectedUnitPrice` as a nonnegative
number in cents precision. It is a confirmation, not a price override: the
request must not also supply `unitPrice` for the line. Any difference from the
server's effective price, including one cent, returns `409 SALE_PRICE_CHANGED`
before numbering or writing the sale. On this response the POS discards payment,
refreshes the cart and waits for explicit reconfirmation; it never retries a
charge automatically. The assertion does not change the identity of a sale:
retries of the same cart and tenders reuse the key and return the original sale
if it already committed, even if the assertion was refreshed. The financed POS
request does not accept the new field.
