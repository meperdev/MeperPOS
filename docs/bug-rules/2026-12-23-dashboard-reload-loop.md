---
date: 2026-12-23
layer: "02"
title: A failed dashboard request reloaded the panel forever
source: "UI pilot review (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/app/dashboard/page.tsx
tests:
  - frontend/src/app/dashboard/page.skeleton.test.tsx
---

`/dashboard` covered its cards with a skeleton while `useDashboard` was loading,
and `TodayStats` reads the same query. When the request failed, the cards mounted
and asked for it again, the page went back to "loading" and unmounted them, and
every query of the panel was sent again about every seven seconds, with no error
ever shown.

The skeleton now stands only until the first answer (`isLoading && !isFetched`),
and the regression test pins that a refetch does not cover the cards.
