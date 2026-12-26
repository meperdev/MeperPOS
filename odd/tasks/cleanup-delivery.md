# Cleanup delivery
Branch: chore/dead-code-cleanup. Base: master d6981e13; original tip: 5705d716.
Strategy: single-pr. Original 19 commits: +1962/-389. Integration first, inventory follow-up outside this PR.

## Specs
S1. «pushea y arma Pr de esto» — «un solo pr»
S2. «Resolver los tres conflictos antes de publicar (recomendado)» — «Traer master a la rama de trabajo, conservar los 19 commits y validar el resultado con el rediseño actual. No se modifica master.»
S3. «Sí, solo el entorno aislado de pruebas (recomendado)» — «Usar el PostgreSQL temporal de Playwright y los servicios locales de la prueba. Sin tocar la base de desarrollo ni producción.»
S4. «luego re tomamos con presramos y ordebes de compra y seguimos el orden que propusiste»

## Tasks
- [x] T1 S2 S3 — inline: integrated master and validated the combined branch in 52c457e.
- [ ] T2 S1 — inline: publish a single PR, check remote state and CI. Delivery only.
- [ ] T3 S4 — separate follow-up: loans and purchase order audit first. Outside delivery branch.

## Log
L1. pushea y arma Pr de esto, luego re tomamos con presramos y ordebes de compra y seguimos el orden que propusiste
L2. «un solo pr» supersedes the stacked selection.
L3. «Resolver los tres conflictos antes de publicar (recomendado)»; «Sí, solo el entorno aislado de pruebas (recomendado)». Scope: npm run smoke in e2e only. No merge into master.
L4. git merge-tree: master moved 165 commits. Conflicts in settings data page, expense form and its test. No branch publication yet.
L5. Merge 52c457e preserves both parents. Real receipt input layout and behavior replace the variant mock; missing and failed jobs both show danger. Independent verification: 57/57, no new references to removed code. Frontend 3133/3133 in 255 files, build and tsc passed. Both lint:ci checks had zero errors; test:eslint-plugin 7 + 30 and bug-log 17 passed.
L6. Isolated smoke initially failed before Playwright (TS2353: stale Prisma client missing CashRegister.locationId). After npx prisma generate, npm run smoke passed 7/7 including lost checkout response recovery. Services and temporary PostgreSQL removed. Full local backend Jest suite not part of this validation.
