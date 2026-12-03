Title: feat(roles): retire the MEMBER role and move members to CASHIER
Base: fix/users-edit-sends-role · Head: feat/retire-member-role
URL: https://github.com/meperdev/MeperPOS/pull/407
## What and why

The product keeps three roles: owner/admin, cashier and a future warehouse role. MEMBER is retired. Migration `20261127120000_retire_member_role` moves every MEMBER membership to CASHIER and defaults new memberships to CASHIER. It runs in one transaction and changes the default first, so the table lock holds in-flight inserts until the rewrite commits. The sandbox seed can no longer plan a MEMBER, and the team screen offers only Cajero, Inventario and Administrador. On purpose, the API still accepts MEMBER until the permission table replaces the hierarchy (phase 4).

Production impact: 2 MEMBER memberships, both sandbox demo users (read-only query on 2026-11-27). Site grants are unchanged: MEMBER and CASHIER are both operational roles, and the principal-site trigger only acts on a demotion from OWNER/ADMIN.

## Trust stack

- [ ] 01 · [ ] 02 · [ ] 03
- [x] Not a fix (feature)

## Acceptance evidence

```text
$ npx jest src/prisma/retire-member-role-migration.spec.ts src/seeding   # RED (5 failed) → GREEN
$ backend full jest on disposable PostgreSQL 17 (prisma migrate deploy)  # 273 suites, 5333 tests passed
$ frontend npx vitest run                                                 # 2389 tests passed (on top of #406)
$ migration on PG17: master chain + 2 MEMBER rows (one with an extra site) → both CASHIER, grants identical; insert without role → CASHIER + principal grant
$ race probe: an insert held open during the migration stays MEMBER with UPDATE-then-ALTER and becomes CASHIER with ALTER-then-UPDATE (shipped order)
$ multisedes upgrade rehearsal: all checks pass except "operational memberships hold exactly the principal grant", which fails identically on master
$ npm run lint:ci                                                         # backend 0 errors, frontend 0 errors
```

Gentle AI native review: started with consent; the refuter could not be captured on OpenCode (gentle-ai#5769), so the candidate was declined. No review receipt.

## Semáforo (suggested)

- [x] **Rojo** — data migration and roles

> Agents never merge. An agent opens the PR and leaves the merge to a human.

## Chain Context

| Field | Value |
|-------|-------|
| Chain | Roles redesign |
| Position | 2 of 5 |
| Base | `fix/users-edit-sends-role` |
| Depends on | #406 |
| Follow-up | #408 — one permission source |
| Review budget | 157 / 400 |
| Ends with | no MEMBER membership; new memberships default to CASHIER |

```text
master
 └── #406 fix/users-edit-sends-role
      └── 📍 #407 feat/retire-member-role
           └── #408 refactor/roles-single-hierarchy
                └── #409 feat/collapse-owner-admin
                     └── #410 feat/collapse-owner-migration
```

- Includes: migration and declaration spec, schema default, sandbox seed, team-screen picker, multisedes rehearsal normalization, docs.
- Excludes: rejecting MEMBER in the API and the platform panel (deferred by product decision); dropping the enum value (phase 4).
- Deploy note: never roll the app back past this migration (runbook, «Migraciones de roles»).

