# Import status recovery and session changes
Branch: fix/loan-receipt-freshness from e287a961. Local only; no push or PR.
Use frontend providers with a simulated API, no real services or database.

## Specs
S1. «si sigue lo recomendado» — «Importaciones y Autenticación».
S2. «las importaciones que pueden quedar bloqueadas después de un error de conexión»
S3. «las consultas innecesarias al cerrar sesión» — «Consultas innecesarias durante el cierre de sesión y ciertos cambios de organización.»

## Tasks
- [x] T1 S1 S2 — inline: distinguish missing imports from a failed status read and check recovery. Commit 76bdf24.
- [ ] T2 S1 S3 — inline: prevent old import status reads after successful logout and organization switch. Commit pending.

## Log
L1. si sigue lo recomendado
L2. Follow-up to PR #450, odd/tasks/product-import-freshness.md L10. Current master includes the retry UI for a failed status read. Check the integrated behavior with actual error flags and preserve the single upload. Limit session changes to the observed import reads.
L3. e287a961..76bdf24 (114 changed lines): two failures on 404 with and without prior progress, then 36/36 page and hook tests. Non-404 retry already refetched status without uploading. 404 now allows reset with no misleading counters. Medium risk; no review due.
