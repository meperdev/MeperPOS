---
date: 2026-12-28
layer: "02"
title: Catch a barcode reader wherever the POS focus is, and never dispatch a transfer on Enter
paths:
  - frontend/src/hooks/useBarcodeScanner.ts
  - frontend/src/hooks/useProducts.ts
  - frontend/src/app/pos/page.tsx
  - frontend/src/components/transfers/NewTransferModal.tsx
tests:
  - frontend/src/app/pos/page.scanner.test.tsx
  - frontend/src/hooks/useBarcodeScanner.test.tsx
  - frontend/src/hooks/useProducts.test.tsx
  - frontend/src/components/transfers/NewTransferModal.test.tsx
  - e2e/tests/pos-scanner.spec.ts
---

A barcode reader is a keyboard: it types wherever the focus is and ends with
Enter. The POS only listened on its search field, so a scan after tapping a
product or a "+" added that product again, a scan in a cart quantity jumped it
to the whole stock, a scan with the cash payment open became the amount
received, and a scan over the receipt only closed it. The field was also
disabled during the lookup, which dropped the next scan, and an offline lookup
waited silently and added the product when the network came back.

The POS now recognises the burst on `window`, gives the field it landed in its
value back and queues the lookups; the quick search fails at once when offline
and after 8 s when the request hangs.

Anything a reader can reach must be tested with real keystrokes: a mocked
`Modal`, `Input` or `useQuickSearchProduct` hides every one of these.

In the new-transfer form the same Enter submitted and dispatched stock. Enter
in its inputs is now cancelled; only the dispatch button sends it.
