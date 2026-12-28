---
date: 2026-12-28
layer: "02"
title: Purchase-order Enter adds only from the text on screen, and a scan adds the scanned product
paths:
  - frontend/src/components/purchase-orders/PurchaseOrderItemEditor.tsx
  - frontend/src/hooks/useProducts.ts
tests:
  - frontend/src/components/purchase-orders/PurchaseOrderItemEditor.test.tsx
  - frontend/src/hooks/useProducts.test.tsx
---

The product search of a purchase order keeps the previous results on screen
while the new ones load, so Enter right after typing (or a barcode reader, which
always is that fast) added a product of the previous search. With fresh results
it added the first of the list, even when another one carried the exact code.
Adding also moves the focus to the quantity, which has no useful maximum: the
next scan was typed there.

Enter now does nothing while the list answers another text, and an exact barcode
or SKU is highlighted ahead of the first result. The editor takes reader scans
wherever the focus is, looks them up one at a time and accepts only an exact
barcode or SKU; quantities and costs keep their value.

A list kept as a placeholder is not an answer to what was typed: any action that
picks from it has to check `isPlaceholderData`.
