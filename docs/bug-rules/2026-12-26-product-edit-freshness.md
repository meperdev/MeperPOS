---
date: 2026-12-26
layer: "02"
title: Product edits must refresh the list and the affected site balances
paths:
  - frontend/src/hooks/useProducts.ts
tests:
  - frontend/src/hooks/useProducts.test.tsx
---

After changing stock from 10 to 6, reopening the editor could still show 10
at the site. The edit refreshed only the list, and even that refresh could be
lost if an earlier list request finished after the save.

On success, `useUpdateProduct` discards pending list reads before invalidation.
When the editor sends stock (including zero), it does the same for the edited
product's site balances. Renaming a tracked product does not reload balances.
Rejected edits leave both reads alone.
