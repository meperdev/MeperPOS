---
date: 2026-12-01
layer: "02"
title: Sales rejects a cart whose prices all start at zero
source: "Medium-severity sales/stock audit, round 2 item 9 (S9)"
pr:
paths:
  - backend/src/sales/sales.service.ts
tests:
  - backend/src/sales/sales.service.payments.spec.ts
  - backend/src/sales/sales.service.spec.ts
---

`SalesService.create` only rejected a negative payable. A cart made entirely of
products priced at zero could therefore get a sale number, produce a stock
movement, and return the cash tender as change without charging anything.

The service now checks, before numbering or creating any records, that at least
one line has a positive catalog price or a positive resolved unit price. The
payment and tax calculations are unchanged. The check does not use the net
subtotal: 100% line discounts, sale-wide discounts, and catalog promotions on
positive prices still work, as do the existing authorized price overrides.
Financing already rejects non-positive new agreements and does not share this
check.

The regression checks the 400 response and no transaction, number or cache
invalidation on rejection. The payment tests now distinguish a truly zero-price
cart from a positive-price cart with a 100% discount; the existing price and
discount tests pin the preserved paths.
