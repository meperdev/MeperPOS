---
date: 2026-12-25
layer: "02"
title: Keep the inventory position when the page size shrinks
source: React pagination audit
paths:
  - frontend/src/app/inventory/page.tsx
tests:
  - frontend/src/app/inventory/page.page-size.test.tsx
---

With 50 products, item 41 starts page 3 at 20 cards per page and page 5 at 10.
After a resize, the old three-page count could reset the new page to 1 before
its results arrived. The page-size test now checks that the remapped page
survives placeholder data, a refetch and a failed request. A successful,
settled response with only four pages must still reset page 5 to page 1.
