---
date: 2026-12-01
layer: "01+02"
title: Financed POS quotes derive principal and IVA from frozen cents
source: "Medium-severity sales/stock audit, round 2 item 10 (S10)"
pr:
paths:
  - backend/src/loans/loans.service.ts
  - backend/src/sales/sale-quote-storage.ts
  - backend/prisma/migrations/20261201110000_pos_quote_line_tax_pricing/migration.sql
tests:
  - backend/src/loans/loans.pos-initiation.spec.ts
  - backend/src/loans/loans.pos-fiscal.int.spec.ts
  - backend/src/sales/sale-quote-storage.spec.ts
---

Financing used to sum unrounded IVA and subtract the sale-wide discount
from the total after tax. It also priced the loan before normalizing the
amounts it froze. The resulting principal could differ from cash checkout or
fail to reconstruct when the paid loan was converted to a sale.

A new agreement is priced from normalized, frozen line amounts. The
sale-wide discount reduces the taxable bases, and the existing sale rules
round IVA per line before summing it. The loan, intent, and quote share one
amount, and completion uses the frozen inputs, not the current catalog.

An immutable server-owned field on the intent selects line pricing only for
new quotes. Existing intents use the original calculation, even when both
calculations give the same payable: a historical fiscal refusal stays a
refusal, and historical line totals stay unchanged. A quote that cannot be
reconstructed by its own calculation still fails closed. No quote JSON or
historical data is rewritten.

Apply the additive migration before starting the new backend. PostgreSQL
rejects a final sale link on a new quote unless the writer acknowledges the
new calculation in the same transaction, for that intent and sale. An older
backend rolls back completion even when both formulas give the same payable;
historical quotes do not require this acknowledgement. Tests pin the rollback,
cent-level sale and fiscal values, paid conversion in both invoicing modes,
and immutable pricing provenance.
