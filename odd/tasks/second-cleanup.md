# Second cleanup and dashboard workload
Branch: fix/loan-receipt-freshness from 9803860. Local only; isolated checks, no live services.
Separate test, frontend, backend and dashboard slices. No push or PR.

## Specs
S1. «Perfecto si, arranca» — «Eliminar las tres pruebas duplicadas y los mocks obsoletos.»
S2. «Confirmar y eliminar los hooks, DTOs e interfaces realmente huérfanos.»
S3. «Optimizar el dashboard sin romper el contrato de la API.»
S4. «Ejecutar la validación integral antes de preparar la entrega.»

## Tasks
- [ ] T1 S1 — inline: remove duplicate test bodies and stale inventory/WhatsApp mocks. Commit pending.
- [ ] T2 S2 — frontend worker: confirm unused hooks, remove only orphans and update live references in docs. Commit pending.
- [ ] T3 S2 — backend worker: confirm orphan DTOs and export interfaces, preserve live request user type. Commit pending.
- [ ] T4 S3 — inline: measure and reduce dashboard query work with the existing API contract intact. Commit pending.
- [ ] T5 S4 — inline: validate the combined local changes within the isolated environment. Commit pending.

## Log
L1. Perfecto si, arranca
L2. Accepted the four recommendations above after the static audit of 48f9d73. Do not delete deferred features or conditional suites. Keep local commits separate; existing branch already exceeds 400 lines.
