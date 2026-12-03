Title: feat(maintenance): add a guarded organization cleanup
Base: master · Head: feat/org-cleanup

URL: https://github.com/meperdev/MeperPOS/pull/417
## What and why

Production holds test organizations that are no longer used (Test Org, Tu estilo, Mercado Central Sandbox, Cosméticos Aurora Sandbox). The platform's own delete cannot remove them, because the payroll, loan and POS-loan tables `RESTRICT` the delete and their history triggers reject it. Their users would also be left behind.

`backend/prisma/cleanup-orgs.ts` deletes whole organizations by id, together with the users they leave without any membership.

**What the dry run shows (default):** per organization, the rows that go, the users deleted and the users kept, the tables it deletes from and the few it locks, and what it cannot delete (Cloudinary images, WhatsApp sessions). It also prints a `CLEANUP_PLAN_DIGEST`.

**What `--apply` requires:** `CLEANUP_CONFIRM` with the exact names, plus that digest, so it deletes exactly what the operator saw. Outside development it also needs `CLEANUP_ALLOW_NON_DEV=true`. `--verify` checks the result read-only.

**It refuses:**
- protected organizations: «Motors Club» always, plus `CLEANUP_PROTECT_ORGS`;
- organizations with fiscal documents;
- users still referenced outside the targets (RESTRICT keys are discovered from `pg_constraint`);
- leaving no active SuperAdmin.

**Inside the single REPEATABLE READ transaction:**
- it re-derives the plan under row locks on the targets, their users and every active SuperAdmin;
- it compares the protected organizations before and after;
- foreign keys stay active;
- it disables only the history triggers of tables that hold target rows, using `ALTER TABLE … DISABLE TRIGGER` as the table owner, so no superuser is needed (Supabase's `postgres` role is not one). It uses `lock_timeout` 3s and re-enables them before COMMIT. A sales-only organization locks no table.

**Exit codes:**
- a failure before COMMIT reports a rollback (exit 1);
- a failure in the post-commit checks reports what was committed and how to inspect the triggers (exit 2).

## Trust stack

- [x] Not a fix (feature: maintenance tool)

## Acceptance evidence

```text
# Disposable PG17, run as a NOSUPERUSER table owner (Supabase shape):
$ ORG_CLEANUP_PG_URL=… npx jest --ci --runInBand src/org-cleanup   # 3 suites, 91 passed
#   incl. a production-shaped E2E: 4 targets + protected Motors Club + 2 SuperAdmins;
#   md5 of every Motors Club row in every organizationId table identical before/after,
#   zero target rows, only orphans + the requested SuperAdmin removed, 16/16 triggers enabled
$ npx jest --ci src/org-cleanup                                    # 66 unit passed (PG suites skip without a URL)
# Real CLI on a seeded DB:
#   stale digest → "the plan changed since the dry run", DB unchanged (exit 1)
#   fresh digest → 1 org, 2 users, 292 rows deleted; --verify "gone"; other org fingerprint unchanged; 0 triggers off
$ npx tsc --noEmit -p tsconfig.build.json                          # clean
```

**Review:**
- **Independent verifier:** S1/S2 met, and its rechecks cleared the findings: no revalidation under lock, a false alarm after COMMIT, refresh tokens left behind.
- **Gentle AI native review:** the refuter corroborated 4 findings, all fixed with RED-first tests:
  - apply was not bound to the dry run;
  - a SuperAdmin race;
  - the post-commit failure report;
  - the trigger lock window.

  The review could not close: the refuter capture stalls on OpenCode 2.4.1 (gentle-ai#5769), so it was declined.

The npm scripts (`cleanup:orgs`, `cleanup:orgs:prod`) and the runbook section come in the seed PR, stacked on this one.

## Semáforo (suggested)

- [ ] **Verde**
- [ ] **Amarillo**
- [x] **Rojo**: irreversible deletion tool for production data

> Agents never merge. An agent opens the PR and leaves the merge to a human.
