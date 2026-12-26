---
date: 2026-12-26
layer: "02"
title: Retire the previous import when a SuperAdmin switches organizations
paths:
  - frontend/src/contexts/ImportContext.tsx
  - frontend/src/hooks/useImport.ts
tests:
  - frontend/src/hooks/useImport.test.ts
---

The organization switch resets active queries before React receives the new
scope. A status read for the old job could run against the new organization,
and removing the query while its observer still used that key recreated it.

Bind an upload to its original scope and check it when React Query decides
whether to refetch. Remove only the retiring status key when the hook changes
jobs. A late response must not restore the previous job or its cached data.

Resetting a mutation observer alone leaves the file and corrected rows in
the mutation cache. Remove the upload and retry entries for this import mode
on reset, without clearing operations belonging to other modules.
