Title: feat(roles): drop OWNER and MEMBER from the role enum
Base: fix/stop-querying-retired-roles · Head: feat/drop-owner-member-roles

URL: https://github.com/meperdev/MeperPOS/pull/415
## What and why

Phase 4 of the roles redesign. The role model becomes the three roles the product uses: **ADMIN** (Propietario/Admin), **CASHIER** and **INVENTORY_USER** (Bodega). OWNER and MEMBER have held no rows in production since `20261127120000` and `20261127130000`. This PR makes them unrepresentable, which also closes MEMBER in the API and in the platform panel.

**Depends on #414**, which must be merged **and deployed** first, because Postgres rejects the old `'OWNER'` filters once the enum drops it. This PR's base is that branch, so it shows only these commits.

The commits are reviewable one by one, and each one is green on its own:

1. `test(roles)`: moves the fixtures off OWNER/MEMBER. They pass against the current five-value enum.
2. `refactor(roles)`: routes and services stop naming the retired roles. ADMIN already inherited them, so ADMIN, CASHIER and INVENTORY_USER keep every route. The matrix snapshot changes only the MEMBER cell, on the 36 routes MEMBER reached by name.
3. `feat(roles)`: the enum drop.
   - The migration `20261127200000_drop_owner_member_roles` runs in one transaction with `lock_timeout` 5s and `SHARE ROW EXCLUSIVE` on `OrganizationUser`. It rewrites any straggler, then recreates `OrgRole` with three labels, keeping `DEFAULT 'CASHIER'`. The principal-site trigger is dropped and recreated around the type change.
   - The hierarchy is now ADMIN ⊃ CASHIER, in both the backend and frontend tables.
   - `@IsEnum(OrgRole)` refuses OWNER and MEMBER in `POST /api/users`, in the platform panel's add-member and role-change, and in the users import sheet.
   - The frontend types, labels and role lists use the three roles.
4. `docs(roles)`: `AGENTS.md`, the current reference docs and the deploy runbook. The runbook gains the deploy order and a lock_timeout recovery that names the failed migration. Historical docs are untouched.

Permission proof: the A/C/I columns of all 220 routes are identical before and after; only the O and M columns disappear. This was checked route by route by the writer, the parent and an independent verifier.

## Trust stack

- [x] Not a fix (feature). It raises #414's rule to layer 01: the retired roles are no longer part of the Prisma type.

## Acceptance evidence

```text
$ backend: npx jest --ci (PostgreSQL 17, fresh DB, at commit 3)   # 278 suites, 5375 passed, 182 skipped, 0 failed
$ backend: npx jest --ci at commit 2                               # 276 suites passed after the M-column snapshot update
$ frontend: npx vitest run                                         # 230 files, 2374 passed
$ npx tsc --noEmit -p tsconfig.build.json                          # clean
$ npx tsc --noEmit -p tsconfig.json                                # 44 errors, the pre-existing set on master
$ npm run lint:ci (backend, frontend)                              # 0 errors
$ backend/test/migrations/multisedes-upgrade.rehearse.sh <fresh DB>
    ✓ no MEMBER / OWNER membership left, primary owner flags unchanged
    ✓ OrgRole holds exactly the three current roles
    ✓ the retired OrgRole type did not survive
    ✓ memberships still default to CASHIER
    ✗ operational memberships hold exactly the principal grant   # pre-existing; fails identically on master
```

- **Independent verifier:** ran the migration SQL on PG17. An OWNER insert waiting on the lock ends up ADMIN. Flags, `joinedAt` and grants are byte-identical before and after. The trigger still grants the principal site on insert and on demotion to CASHIER. The DTOs and the importer refuse both literals.
- **Gentle AI native review** of commit 3 (risk, resilience and reliability lenses): approved. It left 6 non-blocking notes:
  - the migration spec is declaration-only, and the executed proof is the rehearsal;
  - an old instance that accepts MEMBER would get a raw 5xx during the overlap, a narrow platform-panel window;
  - an access token minted with OWNER before the deploy loses ADMIN rights until it refreshes.
- **Not natively reviewed:**
  - commit 1, which is tests only;
  - commit 2, a permission refactor that the matrix diff and the independent verifier cover.

## Deploy

1. #414 is deployed.
2. Merge this PR. Railway runs `prisma migrate deploy`.
3. Check in prod: `select enum_range(null::"OrgRole");` returns `{ADMIN,CASHIER,INVENTORY_USER}`.
4. Never roll back past this migration; fix forward (runbook «Migraciones de roles»).

## Semáforo (suggested)

- [ ] **Verde**
- [ ] **Amarillo**
- [x] **Rojo**: enum migration, auth and roles across 156 files

> Agents never merge. An agent opens the PR and leaves the merge to a human.
