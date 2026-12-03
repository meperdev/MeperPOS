Title: feat(seeding): replace the seeds with one test-organizations seed
Base: feat/org-cleanup · Head: feat/test-accounts-seed

URL: https://github.com/meperdev/MeperPOS/pull/418
## What and why

Five overlapping seeds created different demo organizations locally and in production, so there was no single, known place to test. `backend/prisma/seed-test-orgs.ts` now creates the only two test organizations, identical locally and in production:

| Organization | Plan | Account (ADMIN, primary owner) | Data |
|---|---|---|---|
| Prueba PRO | PRO | `admin.pro@meperpos.test` | Every current section: 2 sites with per-site stock, a transfer, an inventory loan, 4 purchase orders (one sent, with its frozen snapshot), 185 sales, expenses, payroll, money loans, tasks |
| Prueba BASIC | BASIC | `admin.basic@meperpos.test` | Inside `PLAN_LIMITS.BASIC`: 1/3 users, 12/100 products, 5/50 customers, 1/1 register |

**How it runs:**
- dry run by default; `--apply` writes and `--verify` counts per section and plan usage;
- the admins' password comes from `SEED_TEST_ORG_PASSWORD` or a 0600 file, at least 12 characters, never printed;
- an organization that already exists is skipped;
- a slug or name held by a foreign organization is refused before any write;
- one transaction per organization;
- the local SuperAdmin is created only outside production.

**Removed:** `seed.ts`, `seed-org.ts`, `seed-sandbox.ts`, `seed-demo-activity.ts`, their plan and specs, and their six npm scripts.

**Added:** `seed`, `seed:apply`, `seed:verify`, `seed:test-orgs:prod[:apply|:verify]`, and `cleanup:orgs[:prod]` (the CLI from the base PR).

**Docs:** the runbook documents both tools. The READMEs, onboarding, `AGENTS.md` and `CLAUDE.md` point at the new seed.

**Depends on** #417 (base of this PR).

## Trust stack

- [x] Not a fix (feature)

## Acceptance evidence

```text
$ SEED_TEST_ORGS_PG_URL=… npx jest --ci src/seeding src/provisioning src/deployment-runbook.content.spec.ts   # plan 21, guards 14, PG 4 (+ provisioning, runbook contract)
# Disposable PG17: dry run → --apply (2 orgs created) → --apply again (no-op) → --verify (counts above)
# Local inventario_db reset and seeded with it: Prueba PRO, Prueba BASIC, admin@sistema.com (3 users)
$ backend full jest on fresh PG17 (whole branch incl. #417 and the jest fix)   # 283 suites, 5490 passed, 0 failed
$ npx tsc --noEmit -p tsconfig.build.json; npm run lint:ci      # clean; 0 errors
```

## Semáforo (suggested)

- [ ] **Verde**
- [x] **Amarillo**: removes the old seeds and changes `npm run seed`; writes to production only when an operator runs `seed:test-orgs:prod:apply`
- [ ] **Rojo**

> Agents never merge. An agent opens the PR and leaves the merge to a human.
