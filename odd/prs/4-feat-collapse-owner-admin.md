Title: feat(roles): collapse OWNER into ADMIN, keeping the primary owner flag (code)
Base: refactor/roles-single-hierarchy · Head: feat/collapse-owner-admin
URL: https://github.com/meperdev/MeperPOS/pull/409
## What and why

Product decision: OWNER and ADMIN become one role, "Propietario/Admin". The primary owner is the ADMIN membership flagged `isPrimaryOwner`, which is what provisioning already creates. This PR is the code half. It works with OWNER rows still present, and the data migration ships in #410, in a later release.

- `OWNER` can no longer be assigned: `POST /api/users`, the users import sheet and the platform panel (add member, change role) refuse it.
- Creating an ADMIN needs the primary owner or a SUPER_ADMIN. So does resetting the password of the primary owner or of any other ADMIN; resetting your own password is still allowed.
- The users import sheet passes the importing actor, so ADMIN rows follow the same rule as the API.
- Login, organization switch and `/auth/profile` return `isPrimaryOwner`; the team screen offers "Administrador" only to whoever can create one.
- Seeds create the owner as ADMIN + `isPrimaryOwner`. `@Roles` lists drop OWNER; the permission matrix is byte-identical.
- Runbook «Migraciones de roles»: deploy this code before #410, and never roll back past the role migrations.

Behavior changes to note: an ordinary ADMIN can no longer create an ADMIN, nor reset another ADMIN's password. With an organization's owner and one other admin, removing that admin is allowed, because the owner, now an ADMIN, still counts.

## Trust stack

- [x] Not a fix (feature). It contains two review-driven `fix(users)` commits for issues introduced inside this branch, never shipped.

## Acceptance evidence

```text
$ backend full jest on disposable PostgreSQL 17     # 276 suites, 5383 tests passed
$ frontend npx vitest run                            # 230 files, 2397 tests passed
$ npm run smoke (e2e)                                # 6 passed: login, inventory create, POS checkout + /sales, session restore
$ npm run lint:ci                                    # backend 0 errors, frontend 0 errors
$ npm run test:eslint-plugin                         # backend 17/17, frontend 7/7
$ independent verifier recheck: password-reset matrix 24 cells × master/HEAD → only intended cells changed; no write on any denial
```

Gentle AI native review: the final code candidate was approved and acknowledged, and so was the later `isPrimaryOwner` commit. Two earlier candidates found real blockers, all fixed here: the owner's password protection after the collapse, the mixed-version deploy window, the int-test teardown scope and self-reset. Those candidates were declined because the refuter cannot be captured on OpenCode (gentle-ai#5769).

## Semáforo (suggested)

- [x] **Rojo** — auth and user management

> Agents never merge. An agent opens the PR and leaves the merge to a human.

## Chain Context

| Field | Value |
|-------|-------|
| Chain | Roles redesign |
| Position | 4 of 5 |
| Base | `refactor/roles-single-hierarchy` |
| Depends on | #408 |
| Follow-up | #410 — the OWNER data migration, **in the next release** |
| Review budget | 1,147 / 400 → **size:exception requested**: one rule set (who may create and manage admins) plus its tests, seeds and the `@Roles` cleanup. Splitting it ships a window where the owner is unprotected or OWNER is still assignable. Review commit by commit. |
| Ends with | the owner is protected by `isPrimaryOwner`, OWNER is unassignable, and the code is ready for the migration |

```text
master
 └── #406 fix/users-edit-sends-role
      └── #407 feat/retire-member-role
           └── #408 refactor/roles-single-hierarchy
                └── 📍 #409 feat/collapse-owner-admin
                     └── #410 feat/collapse-owner-migration
```

- Excludes: the data migration (#410); owner-facing ownership transfer (new feature); protecting the owner on update/toggle-active (pre-existing gap, its own PR); dropping enum values (phase 4).

