Title: fix(test): keep jest suites out of the development database
Base: master · Head: fix/jest-dev-db

URL: https://github.com/meperdev/MeperPOS/pull/416
## What and why

`npm test` loads `.env.development`, whose `DATABASE_URL` points at `inventario_db`, the database developers log into. Some integration suites keep their rows on purpose (`loans.pos-fiscal.int.spec.ts`, `loans.pos-quote-tax-code.int.spec.ts`). So every local run left fixture organizations behind: dozens of «T4i active» / «T4i inactive» and 164 users. CI never saw it, because CI already uses `meperpos_test`.

The fix is a jest `globalSetup` (`test/global-setup.ts`):
- it redirects a `DATABASE_URL` that names `inventario_db` to `meperpos_test` on the same server;
- it runs `prisma migrate deploy` there before the first suite;
- workers inherit the new URL;
- if the migration fails, it warns and never falls back to the development database.

`payroll-concurrency.int.spec.ts`, the only suite that required `inventario_db`, now requires `meperpos_test`.

## Trust stack

The fix was raised to:

- [ ] **01 types/boundaries**
- [x] **02 lint/test**: `src/testing/test-database.ts` + `test/global-setup.ts`, pinned by `src/testing/test-database.spec.ts`
- [ ] **03 prose**
- [ ] Not a fix

Rule or test path: `backend/src/testing/test-database.spec.ts`

- [x] Added `docs/bug-rules/2026-11-27-tests-write-dev-db.md`

## Acceptance evidence

```text
$ npx jest src/testing/test-database.spec.ts    # RED: module missing → GREEN 8/8
# Probe, disposable PG17 with DATABASE_URL=…/inventario_db:
$ npx jest src/loans/loans.pos-quote-tax-code.int.spec.ts
  [jest] DATABASE_URL named inventario_db; suites run on meperpos_test (migrated).
  Tests: 11 passed          # its 2 orgs landed in meperpos_test; inventario_db got nothing
$ PAYROLL_PG_INT=1 npx jest src/payroll/payroll-concurrency.int.spec.ts
  12 passed, 1 failed       # test 4 (50 vs 70) fails identically on master with inventario_db: pre-existing, opt-in, not in CI
$ npx tsc --noEmit -p tsconfig.build.json      # clean
```

## Semáforo (suggested)

- [x] **Verde**: test infrastructure only
- [ ] **Amarillo**
- [ ] **Rojo**

> Agents never merge. An agent opens the PR and leaves the merge to a human.
