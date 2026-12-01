---
date: 2026-12-01
layer: "02"
title: POS treated the physical shelf count as sellable, ignoring stock reserved by other orders
source: "Medium-severity sales/stock audit, round 2 item 7 (S6)"
pr:
paths:
  - frontend/src/lib/product-type.ts
  - frontend/src/app/pos/page.tsx
  - frontend/src/hooks/usePausedSales.ts
tests:
  - frontend/src/lib/product-type.test.ts
  - frontend/src/app/pos/page.behavior.test.tsx
  - frontend/src/hooks/usePausedSales.test.tsx
---

The product API has returned `availableStock` — physical stock minus the units
other orders reserved, projected for the site the POS is selling from — and the
sale endpoint enforces it. The POS ignored it: `addCartLine`, the scanner and
the paused-sale resume all capped quantities with `effectiveStock`, the physical
count. With 10 on the shelf and 3 reserved, the till still let the cashier add
8, said a reserved-out product had stock, and resumed a paused draft without
noticing that availability had fallen below what was paused. The rejection only
arrived from the server, after the cashier had already assembled the cart.

`product-type.ts` now exports `sellableStock`, next to `effectiveStock` and
keeping the same structural shape: it answers with the server's
`availableStock` when the payload carries it, treats a real `0` as zero rather
than as "missing", falls back to the physical stock only for payloads that
predate the field, and leaves a service or `tracksStock: false` item unbounded
exactly as before. Reservation arithmetic is never recomputed on the client, so
the two sides of the app cannot drift. The POS tile add, the scanner's
out-of-stock and already-at-maximum answers and the paused-sale backfill all go
through it; nothing else changed about site scoping, service behavior, the
checkout preflight or the server guard.

A resume no longer assumes the paused quantities still fit. Availability must
come from the site the till sells from, and the product detail payload carries
the organization aggregate, which hides a shortage that another site's units
would cover. Each resumed line therefore loads
`GET /products/:id/stock-by-site` alongside the existing detail read: a tracked
item is capped by the row whose `locationId` is the active site. A missing row
or a product reported missing (HTTP 404) restores that line at zero available,
so the cashier can remove it and keep the rest of the sale. If the read fails
otherwise, the resume stops with `No se pudo confirmar la disponibilidad en esta
sede. Intenta reanudar la venta de nuevo.` The aggregate is never substituted;
that failure leaves the cart and draft untouched for retry. A service or
untracked item needs no site row and keeps its unbounded ceiling, and a failed
detail read can still use the paused snapshot for pricing.

With the site figure loaded, a resume keeps every stored line and quantity and
— only when a line now exceeds that availability — shows the existing warning
toast naming the product and the shortage (`2 disponibles de 5. Revisa el
carrito antes de cobrar.`). Committing the cart is the reviewed gate: one
`reviewCartBeforeCommit` answers both entry points, so the payment dialog
(`openPaymentModal`) and the financing confirmation (`openFinanceConfirm`) both
refuse to open while any line holds more units than its availability, with one
error toast and no new modal. Both openers report whether they opened, so the
phone drawer hides itself and records its origin only on success: a refused
review leaves the drawer open on the line the cashier has to fix. The cashier
reviews the line down to the availability, and payment or financing then opens
normally.

The regression tests pin each rule through the public interface: the helper's
precedence, zero and fallback; a tile capped at availability instead of the
shelf count; a scan refused because the whole physical stock is reserved; a
resumed draft whose detail payload says 10 organization-wide while its own site
reports 2, keeping the five paused units, warning about the two available ones,
and refusing both the payment dialog and the financing confirmation until the
line is reviewed down; the phone drawer staying open through that refusal; a
missing row or product removable without losing other lines; a temporary read
failure leaving the draft intact for retry; and the legacy backfill using the
server figure.
