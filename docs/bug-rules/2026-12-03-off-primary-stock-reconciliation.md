---
date: 2026-12-03
layer: "02"
title: Reconcile stock outside the primary site before disabling inventory tracking
source: "Read-only inventory audit (finding 2)"
paths:
  - backend/src/products/products.service.ts
  - frontend/src/app/inventory/page.tsx
tests:
  - backend/src/products/products.service.service-type.spec.ts
  - frontend/src/app/inventory/page.site-stock.test.tsx
---

A product edit that turns off inventory tracking sent the entire organization stock delta to the primary site. When units were in a different site, the edit failed without identifying where they were. Selecting a service also hid the site balances in the editor.

The conversion now refuses before changing stock or the product if any units remain outside the primary site. The conflict names the sites and their balances. Use a separate site adjustment to reconcile that stock, then retry. The editor keeps the site balances visible and explains the existing adjustment of any balance in the primary site.
