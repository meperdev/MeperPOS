# Import status recovery and session changes
Branch: fix/loan-receipt-freshness from e287a961. Local only; no push or PR.
Use frontend providers with a simulated API, no real services or database.

## Specs
S1. «si sigue lo recomendado» — «Importaciones y Autenticación».
S2. «las importaciones que pueden quedar bloqueadas después de un error de conexión»
S3. «las consultas innecesarias al cerrar sesión» — «Consultas innecesarias durante el cierre de sesión y ciertos cambios de organización.»

## Tasks
- [x] T1 S1 S2 — inline: distinguish missing imports from a failed status read and check recovery. Commit 76bdf24.
- [x] T2 S1 S3 — inline: prevent old import status reads after successful logout and organization switch. Commit 48f9d73.

## Log
L1. si sigue lo recomendado
L2. Follow-up to PR #450, odd/tasks/product-import-freshness.md L10. Current master includes the retry UI for a failed status read. Check the integrated behavior with actual error flags and preserve the single upload. Limit session changes to the observed import reads.
L3. e287a961..76bdf24 (114 changed lines): two failures on 404 with and without prior progress, then 36/36 page and hook tests. Non-404 retry already refetched status without uploading. 404 now allows reset with no misleading counters. Medium risk; no review due.
L4. 76bdf24..48f9d73 (93 changed lines): both transitions made two GETs instead of one. The owner scope fixed logout; skipping the outgoing full import in the immediate identity-switch invalidation fixed select-org. ESLint required the full user dependency. No session policy change.
L5. Final tree 826aa669: 68 focused, 3181 frontend tests (256 files), build and tsc passed. Lint: 0 errors, existing warnings in ImageUpload and api. 65 bug rules. Independent jsdom probes with simulated API: 33/56 before T1, 35/56 before T2, 56/56 final including late responses, SuperAdmin changes, failed transitions and unrelated refetches. No browser, real database or backend runs for this unit.
L6. Risk item 2. Approved review-eb3aa684b698284f. R3-001 suggested direct coverage of live SuperAdmin selection in the added integration tests; verified independently. Local slices only; branch above 400 lines overall. Delivery undecided.
