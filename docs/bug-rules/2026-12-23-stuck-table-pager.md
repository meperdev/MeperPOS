---
date: 2026-12-23
layer: "02"
title: The next-page button of a table could get stuck
source: "Verification of the list pages (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/hooks/useResponsivePageSize.ts
tests:
  - frontend/src/hooks/useResponsivePageSize.test.ts
---

Table view sized its page from the first rendered row. Where rows differ in
height (inventory at 1024px has 61, 65 and 85px rows), every page turn gave
another size, the page was remapped to keep the reader in place, and "Siguiente"
went back to where it came from.

The tallest row seen at the current width now decides, so the size settles, and
the message row of an empty table is not measured as a row.
