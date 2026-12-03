---
date: 2026-12-03
layer: "02"
title: Keep products stock-tracked while units are in transit
source: "Read-only inventory audit (finding 1, high severity)"
paths:
  - backend/src/products/products.service.ts
  - backend/src/transfers/transfers.service.ts
tests:
  - backend/src/products/products.service.service-type.spec.ts
  - backend/src/transfers/transfers.http.int.spec.ts
---

Dispatch removed units from the on-hand aggregate, letting a product edit turn off
tracking while those units were still in transit. Receipt and cancellation could
then credit an item that no longer tracked stock.

The Serializable product edit now checks for in-transit lines and requires a zero
aggregate after its site delta; the version check alone cannot detect a transfer
that closed after the outside stock read. Both closures validate every line before
crediting any. An administrator can [restore tracking and retry](../referencias/transferencias.md#conciliación-de-una-transferencia-con-datos-inconsistentes)
without moving or discarding stock during the edit.
