Title: feat(roles): migrate OWNER memberships to ADMIN
Base: feat/collapse-owner-admin · Head: feat/collapse-owner-migration
URL: https://github.com/meperdev/MeperPOS/pull/410
## What and why

The data half of the OWNER → ADMIN collapse. Migration `20261127130000_collapse_owner_into_admin` moves every OWNER membership to ADMIN and keeps `isPrimaryOwner`, under `LOCK TABLE "OrganizationUser" IN SHARE ROW EXCLUSIVE MODE` in one transaction. It brings back its declaration spec and the upgrade rehearsal's OWNER checks: OWNER is read as ADMIN in the checksum, no OWNER may be left, and primary-owner flags must be unchanged.

**Deploy only after #409 is live everywhere.** If old code is still serving while this migration commits, any ADMIN could reset the owner's password (runbook, «Migraciones de roles»). Never roll back past it. If `migrate deploy` aborts on `lock_timeout`: `npx prisma migrate resolve --rolled-back 20261127130000_collapse_owner_into_admin`, then deploy again.

Production impact: 2 OWNER memberships, both sandbox demo users, both flagged `isPrimaryOwner` (read-only query on 2026-11-27).

## Trust stack

- [x] Not a fix (data migration)

## Acceptance evidence

```text
$ npx jest src/prisma                                # 159 tests passed
$ PG17: parent chain + OWNER primary, OWNER without flag, ADMIN, CASHIER with 2 grants, plus an OWNER insert held open during the migration
      → all OWNER became ADMIN; isPrimaryOwner, joinedAt and grants unchanged; 0 OWNER left
$ multisedes upgrade rehearsal (93 migrations): no MEMBER/OWNER left, primary-owner flags unchanged, checksums equal;
      only "operational memberships hold exactly the principal grant" fails, identically on master
$ npm run lint:ci                                    # backend 0 errors, frontend 0 errors
```

Gentle AI native review: approved and acknowledged (risk + resilience lenses).

## Semáforo (suggested)

- [x] **Rojo** — irreversible data migration

> Agents never merge. An agent opens the PR and leaves the merge to a human.

## Chain Context

| Field | Value |
|-------|-------|
| Chain | Roles redesign |
| Position | 5 of 5 |
| Base | `feat/collapse-owner-admin` |
| Depends on | #409, **deployed** |
| Follow-up | Phase 4: drop OWNER and MEMBER from the enum once both migrations are in production |
| Review budget | 132 / 400 |
| Ends with | no OWNER membership left |

```text
master
 └── #406 fix/users-edit-sends-role
      └── #407 feat/retire-member-role
           └── #408 refactor/roles-single-hierarchy
                └── #409 feat/collapse-owner-admin
                     └── 📍 #410 feat/collapse-owner-migration
```

