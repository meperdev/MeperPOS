# Cleanup delivery
Branch: chore/dead-code-cleanup. Base: master d6981e13; original tip: 5705d716.
Strategy: single-pr. Original 19 commits: +1962/-389. Integration first, inventory follow-up outside this PR.

## Specs
S1. «pushea y arma Pr de esto» — «un solo pr»
S2. «Resolver los tres conflictos antes de publicar (recomendado)» — «Traer master a la rama de trabajo, conservar los 19 commits y validar el resultado con el rediseño actual. No se modifica master.»
S3. «Sí, solo el entorno aislado de pruebas (recomendado)» — «Usar el PostgreSQL temporal de Playwright y los servicios locales de la prueba. Sin tocar la base de desarrollo ni producción.»
S4. «luego re tomamos con presramos y ordebes de compra y seguimos el orden que propusiste»

## Tasks
- [ ] T1 S2 S3 — inline: integrate master and validate the combined branch. Commit pending.
- [ ] T2 S1 — inline: publish a single PR, check remote state and CI. Delivery only.
- [ ] T3 S4 — separate follow-up: loans and purchase order audit first. Outside delivery branch.

## Log
L1. pushea y arma Pr de esto, luego re tomamos con presramos y ordebes de compra y seguimos el orden que propusiste
L2. «un solo pr» supersedes the stacked selection.
L3. «Resolver los tres conflictos antes de publicar (recomendado)»; «Sí, solo el entorno aislado de pruebas (recomendado)». Scope: npm run smoke in e2e only. No merge into master.
L4. git merge-tree: master moved 165 commits. Conflicts in settings data page, expense form and its test. No branch publication yet.
