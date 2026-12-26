---
date: 2026-12-25
layer: "02"
title: A manual stock adjustment must discard reads still pending
paths:
  - frontend/src/hooks/useProductStock.ts
tests:
  - frontend/src/hooks/useProductStock.test.ts
---

A product list, product detail or site breakdown still on its first load when a
manual adjustment succeeded could show the units from before the move. The hook
only called `invalidateQueries`, which reuses a pending first load, and its late
response cleared the invalidation, so a list closed meanwhile also stayed stale
for the 60-second staleTime. `useAdjustProductStock` now uses
`invalidateAfterWrite` for the same three queries. A rejected adjustment cancels
nothing. The test answers the pre-write reads late through the real query hooks.
