Title: fix(users): stop sending role from the edit dialog
Base: master · Head: fix/users-edit-sends-role
URL: https://github.com/meperdev/MeperPOS/pull/406
## What and why

Every edit from the team screen ("Editar usuario") failed with `400 property role should not exist`. The dialog sent its whole form (`{ name, email, role }`) to `PUT /users/:id`, but `UpdateUserDto` has no `role` and the global `ValidationPipe` runs with `forbidNonWhitelisted`. No endpoint changes a role, so the dialog loses its role select and the request carries only name and email.

## Trust stack

The fix was raised to:

- [x] **01 types/boundaries** — `UpdateUserPayload` (`frontend/src/hooks/useUsers.ts`) no longer has `role`, so sending one does not type-check
- [x] **02 lint/test** — regression test
- [ ] **03 prose**
- [ ] Not a fix

Rule or test path: `frontend/src/hooks/useUsers.ts`, `frontend/src/components/users/UsersManagementPage.test.tsx` ("edits only name and email, never a role the API rejects")

- [x] Added one entry file under `docs/bug-rules/` (`2026-11-27-users-edit-sends-role.md`)

The same suite's password-reveal test now waits for the dialog's initial focus; it raced the Modal's `requestAnimationFrame` focus and typed into "Nombre" when a test ran before it.

## Acceptance evidence

```text
$ npx vitest run src/components/users     # RED before the change: the new test failed
$ npx vitest run                           # frontend: 230 files, 2389 tests passed
$ npm run lint:ci                          # backend 0 errors, frontend 0 errors
$ npm run test:eslint-plugin               # backend 17/17, frontend 7/7
```

## Semáforo (suggested)

- [ ] **Verde**
- [x] **Amarillo** — small frontend fix on the team screen
- [ ] **Rojo**

> Agents never merge. An agent opens the PR and leaves the merge to a human.

## Chain Context

| Field | Value |
|-------|-------|
| Chain | Roles redesign (architecture/roles-redesign) |
| Tracker PR | Not needed (stacked PRs to master) |
| Position | 1 of 5 |
| Base | `master` |
| Depends on | None |
| Follow-up | #407 — retire MEMBER |
| Review budget | 98 / 400 |
| Starts at | master |
| Ends with | user edits from the team screen succeed |

```text
master
 └── 📍 #406 fix/users-edit-sends-role
      └── #407 feat/retire-member-role
           └── #408 refactor/roles-single-hierarchy
                └── #409 feat/collapse-owner-admin
                     └── #410 feat/collapse-owner-migration
```

- Includes: the edit request shape, the edit dialog, the regression test, the bug-rule entry.
- Excludes: changing roles from the UI (no endpoint exists; it needs an audited one).

