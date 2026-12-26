---
date: 2026-12-25
layer: "02"
title: Cancel pending expense reads before invalidating them after a save
paths:
  - frontend/src/hooks/invalidateAfterWrite.ts
  - frontend/src/hooks/useExpenses.ts
tests:
  - frontend/src/hooks/useExpenses.test.ts
---

A save made during a first expense load left the pre-save snapshot on screen.
`invalidateQueries` reuses a pending GET when the query has no data yet, and
that response then cleared the invalidation, so it stayed fresh for the whole
staleTime. An unmounted list refetching during a save was marked fresh the same
way. `invalidateAfterWrite` cancels pending reads before invalidating; the
tests delay the old GET past the save on a real QueryClient and check the data.
