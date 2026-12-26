---
date: 2026-12-25
layer: "02"
title: Refresh the active monthly expense summary only once per save
paths:
  - frontend/src/hooks/useExpenses.ts
tests:
  - frontend/src/hooks/useExpenses.test.ts
---

An expense save invalidated both the expenses prefix and its summary child.
With a monthly summary already loaded, this started two more GETs for the
same month. The group creation test now loads the summary on a shared query
client, saves and checks that one additional GET returns the updated total.
