Title: fix(roles): stop querying memberships by the retired OWNER role
Base: master · Head: fix/stop-querying-retired-roles

URL: https://github.com/meperdev/MeperPOS/pull/414
## What and why

Four Prisma filters still matched `role IN ('OWNER', 'ADMIN')`:
- stock-alert recipients;
- two inventory-loan admin checks;
- WhatsApp delivery recipients.

Production holds no OWNER membership since `20261127130000_collapse_owner_into_admin`, so matching ADMIN alone returns the same rows.

**This PR must be deployed before the phase 4 PR**, the one that drops OWNER and MEMBER from the enum. Postgres rejects an enum literal that no longer exists. Without this PR, an instance still running the old filters would fail in two cases:
- while the drop migration applies during the deploy overlap;
- indefinitely, if that rollout fails after migrating.

## Trust stack

The fix was raised to:

- [x] **01 types/boundaries**: the follow-up enum drop removes OWNER and MEMBER from the Prisma `OrgRole` type, so TypeScript rejects any new filter that names them. This PR is the code-first half that makes that migration safe to apply.
- [ ] **02 lint/test**
- [ ] **03 prose**
- [ ] Not a fix

Rule or test path: `backend/src/loans/inventory-loans.service.spec.ts` (an ADMIN membership is administrative), `backend/test/migrations/multisedes-upgrade.rehearse.sh` (pins the enum in the follow-up).

- [x] Added `docs/bug-rules/2026-11-27-stop-querying-retired-owner-role.md`

## Acceptance evidence

```text
$ npx jest --ci src/alerts src/loans src/whatsapp   # PostgreSQL 17, fresh DB: 43 suites, 1918 passed, 14 skipped, 0 failed
                                                    # (inventory-loans.service.spec cases that modelled an OWNER membership now use ADMIN)
$ npx tsc --noEmit -p tsconfig.build.json           # clean
$ npx tsc --noEmit -p tsconfig.json                 # 44 errors, the pre-existing set on master
$ npx eslint <changed files>                        # 0 errors
```

Deploy order: merge this PR, wait for its Railway deploy to finish, then merge phase 4.

## Semáforo (suggested)

- [ ] **Verde**
- [x] **Amarillo**: 5 lines of query change, no migration; inventory and alerts touched
- [ ] **Rojo**

> Agents never merge. An agent opens the PR and leaves the merge to a human.
