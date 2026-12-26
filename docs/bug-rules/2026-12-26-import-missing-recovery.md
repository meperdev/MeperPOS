---
date: 2026-12-26
layer: "02"
title: Distinguish a missing import from a failed status request
paths:
  - frontend/src/app/settings/(data)/data/page.tsx
tests:
  - frontend/src/app/settings/(data)/data/page.test.tsx
---

A status 404 sets both `isError` and `jobMissing`. The general error panel
hid the reset action and offered to poll a missing job again.

Offer “Nueva importación” for a missing job, with no counters or sheets from
an earlier response. For a failed first read without a 404, “Reintentar”
requests only the existing job's status, never a second upload.
