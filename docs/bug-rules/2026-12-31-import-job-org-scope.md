---
date: 2026-12-31
layer: "01+02"
title: Bind import status and row retry to the job's organization
source: "#113 (AUDIT-FINDING-005)"
pr:
paths:
  - backend/src/imports/imports.controller.ts
  - backend/src/imports/imports.service.ts
  - backend/src/imports/multi-sheet-import.service.ts
tests:
  - backend/src/imports/imports.service.int.spec.ts
---

`GET /imports/:jobId/status` and `POST /imports/:jobId/retry-row` looked a job
up by user only. An admin of two organizations who switched to B could read a
job of A and retry its rows. The guards had verified the role and status in B,
but the retry wrote to A, even after losing the membership there or with A
suspended. Only confirm and retry-images compared the organization, each with
its own check.

`getJobOrThrow` in both importers now owns the check, and the organization is
a required argument of it and of every public method that takes a job id, so a
new caller that forgets it does not compile. A job of another organization
answers the same 404 as a missing one. The regression test drives both
importers through the controller as one admin of two organizations and asserts
that the job is unchanged and nothing is written.
