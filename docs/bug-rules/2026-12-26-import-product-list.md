---
date: 2026-12-26
layer: "02"
title: Refresh the product list when an import actually creates products
paths:
  - frontend/src/hooks/useImport.ts
  - frontend/src/contexts/ImportContext.tsx
  - frontend/src/app/settings/(data)/data/page.tsx
tests:
  - frontend/src/hooks/useImport.test.ts
  - frontend/src/app/settings/(data)/data/page.test.tsx
---

Starting a job does not mean its rows have been written. The settings page used
to stop polling when unmounted, and a late product list could hide a retried
row even after the server created it.

A single import provider follows the job across internal navigation. A terminal
status (including a partial failure) and a successful row retry both report a
cumulative product count. Refresh lists when that count becomes positive or
increases, not for other sheets or a failed correction. Discard pending reads
first. A missing job stops polling and allows a new import. Reset on logout or
organization change; a late upload or retry must not restore the old job.
