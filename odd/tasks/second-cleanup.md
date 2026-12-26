# Second cleanup and dashboard workload
Branch: fix/loan-receipt-freshness from 9803860. Local only; isolated checks, no live services.
Separate test, frontend, backend and dashboard slices. No push or PR.

## Specs
S1. «Perfecto si, arranca» — «Eliminar las tres pruebas duplicadas y los mocks obsoletos.»
S2. «Confirmar y eliminar los hooks, DTOs e interfaces realmente huérfanos.»
S3. «Optimizar el dashboard sin romper el contrato de la API.»
S4. «Ejecutar la validación integral antes de preparar la entrega.»

## Tasks
- [x] T1 S1 — inline: remove duplicate test bodies and stale inventory/WhatsApp mocks. Commit a076af1f.
- [x] T2 S2 — frontend worker: confirm unused hooks, remove only orphans and update live references in docs. Commit 32407e36.
- [x] T3 S2 — backend worker: confirm orphan DTOs and export interfaces, preserve live request user type. Commit 1a5b8410.
- [ ] T4 S3 — inline: measure and reduce dashboard query work with the existing API contract intact. Commit pending.
- [ ] T5 S4 — inline: validate the combined local changes within the isolated environment. Commit pending.

## Log
L1. Perfecto si, arranca
L2. Accepted the four recommendations above after the static audit of 48f9d73. Do not delete deferred features or conditional suites. Keep local commits separate; existing branch already exceeds 400 lines.
L3. Three identical bodies removed, including retention of [#15]. Isolated Jest 86 → 83 passing; 149/149 inventory and WhatsApp checks both times. No runtime changes.
L4. a076af1f..32407e36 (183 lines): no callers of 12 hooks, including tests, aliases and barrel exports. Removed the last unused InventoryMovement type. Kept transfer invalidation behavior. 332 hook tests and frontend tsc passed.
L5. Backend slice (132 lines): removed two unused DTOs and unused export interfaces and re-exports, retained RequestUser. No route or active validation changes. 279 isolated tests, Nest build, review-7b42a97aedc5e87a approved.
