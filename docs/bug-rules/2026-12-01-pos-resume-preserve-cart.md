---
date: 2026-12-01
layer: "02"
title: Resuming a paused POS sale replaced the live cart and deleted the paused draft
source: "Medium-severity sales audit, round 2 item 8"
pr:
paths:
  - frontend/src/app/pos/page.tsx
tests:
  - frontend/src/app/pos/page.behavior.test.tsx
---

`handleResumeSale` in the POS page checked that the scope was still the same, that
no checkout or financing owned the cart and that the resume was not already
running — but never that the cart it was about to write into was empty. A cashier
with lines already in the cart who opened «Ventas pausadas» and pressed
«Reanudar» had `setCart(repricedCart)` run over those lines and then
`deletePausedSale(saleId)` delete the draft they resumed, so both orders were lost
in one tap: the draft was gone and the cart they were building had been replaced.
The same hole stayed open across the awaited repricing: those requests resolve one
per line, `addToCart` accepts a grid tap or a scan meanwhile (the resume does not
take the cart lock), and the settled response then overwrote the line the cashier
had just added and deleted the draft behind it.

The live cart now wins, and the guard is the existing `cartRef` mirror rather than
new state, so the answer is the same before React re-renders as on the next click:

- before `getPausedSale` and the repricing requests, a non-empty cart returns with
  `Pausa o vacía el carrito actual antes de reanudar una venta`, so nothing is
  fetched, no cart line, customer or sale-wide discount is touched and the draft
  stays stored in its own `[userId, organizationId, siteId]` scope;
- after the awaited repricing settles, the same check runs again against the
  mirror, because a tile tap or a scan can have produced a cart in that window.

Scope changes and the checkout/financing lock keep their precedence, a successful
resume on an empty cart still reprices from the current product state and deletes
the source draft only after the cart is restored, and no money, stock or
tax derivation changed.

One more leak lived on the successful path. Emptying the cart by deleting its last
line is the documented way in, and that removal opens the cart's reversible
`Deshacer` offer for the line just deleted. A resume that then replaced the cart
left that offer standing, still describing the previous sale's line, and
`undoRemove` would splice it back into the resumed cart — so accepting it added a
line from a different order. `cartUndo.clearUndo()` now runs only where the new
cart is actually assigned, next to `setCart(repricedCart)`, so nothing the
previous sale could take back survives into the restored one. A resume that
returns before that point (a live cart, a scope change, an unreadable draft)
leaves the cashier's own offer exactly as it was.

`page.behavior.test.tsx` («POS paused sale resume keeps the live cart (S8)») pins
both: the initial refusal (live line and total intact, no product request, draft
still stored, sentence-case notice), the in-flight race (a tile tap during the
awaited repricing survives, the draft survives, the notice repeats), the undo
offer dropped on a successful replacement (no `Deshacer`, no old line applied),
and the failed resume that keeps the current offer usable. A lint rule was not
added: recognising "this write needed an emptiness check" is page-specific
ordering, which the regression states directly.
