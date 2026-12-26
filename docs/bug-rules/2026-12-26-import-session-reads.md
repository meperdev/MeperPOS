---
date: 2026-12-26
layer: "02"
title: Retire the previous import without a final status request
paths:
  - frontend/src/contexts/ImportContext.tsx
  - frontend/src/contexts/AuthContext.tsx
tests:
  - frontend/src/contexts/AuthContext.session.test.tsx
  - frontend/src/hooks/useImport.test.ts
---

Clearing the cache on logout could recreate an enabled import observer before
its reset. Selecting another organization also invalidated that observer
before React received the new identity.

Use the same owner identity for the job and the observer, including the live
SuperAdmin selection. During an identity switch, skip the outgoing full
import in the immediate refetch. Keep the session cache teardown intact.
