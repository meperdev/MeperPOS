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
- [x] T4 S3 — inline: measure and reduce dashboard query work with the existing API contract intact. Commit a58976d7.
- [x] T5 S4 — inline: validate the combined local changes within the isolated environment. Commit a58976d7 (validated tree).

## Log
L1. Perfecto si, arranca
L2. Accepted the four recommendations above after the static audit of 48f9d73. Do not delete deferred features or conditional suites. Keep local commits separate; existing branch already exceeds 400 lines.
L3. Three identical bodies removed, including retention of [#15]. Isolated Jest 86 → 83 passing; 149/149 inventory and WhatsApp checks both times. No runtime changes.
L4. a076af1f..32407e36 (183 lines): no callers of 12 hooks, including tests, aliases and barrel exports. Removed the last unused InventoryMovement type. Kept transfer invalidation behavior. 332 hook tests and frontend tsc passed.
L5. Backend slice (132 lines): removed two unused DTOs and unused export interfaces and re-exports, retained RequestUser. No route or active validation changes. 279 isolated tests, Nest build, review-7b42a97aedc5e87a approved.
L6. Dashboard slice (309 lines): first Jest and Vitest summary checks failed on the old response and request. With view=summary, 12 → 4 Prisma operations on miss, 0 on hit. Unchanged full response and keys; both views evict by organization. Independent checks 27/33 exposed collisions; 3 failing regression tests, then 28/28 site tests and 33/33 independent probes. Risk item 3. Approved review-70ab1ac4e805f329; follow-ups on validation naming, explicit org scope and a permanent open-ended range test. No latency measurement.
L7. Final local checks at a58976d7: Next build, 3182/3182 frontend tests, frontend tsc, Nest build, 432/432 isolated backend tests in 17 suites and 1 snapshot. ESLint 0 errors (2 frontend, 2786 backend warnings), 54 plugin/rule tests and 65 bug entries OK. Corrected a Prettier failure and an inferred return type that caused TS2352. Backend global tsc still exits 2; all 43 diagnostics byte-identical to the prior baseline log. No new type failures. Full DB suite, browser smoke, real latency and live services excluded. No publication.
