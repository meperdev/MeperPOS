Title: fix(users): protect admin accounts from edits, deactivation and removal by ordinary admins
Base: master · Head: fix/users-protect-admin-accounts

URL: https://github.com/meperdev/MeperPOS/pull/412
## What and why

`PUT /users/:id`, `PUT /users/:id/toggle-active` and `DELETE /users/:id` require only ADMIN, and the service checked nothing about the target's rank. After OWNER was folded into ADMIN (#409), any ordinary ADMIN could rename the primary owner, change their email (locking them out of their login) or deactivate them, do the same to every other admin, and remove any other admin from the organization. Only password resets were protected, by a check that lived inside `resetPassword`.

That check becomes `assertMayManageAdminAccount`, shared by reset, edit, deactivate and remove:

- Only the primary owner or a SUPER_ADMIN may manage an admin-rank account (ADMIN, or a leftover OWNER) or the primary owner's account.
- Editing or resetting one's own account is allowed. Deactivating or removing oneself is still refused, as before, and removing the primary owner keeps its existing 400 ("Transfer ownership first").
- A missing actor is never let through.

The actor is now a required parameter of all four operations, so a caller that forgets it does not compile. The controller forwards it.

## Trust stack

The fix was raised to:

- [x] **01 types/boundaries** — the actor is a required parameter of `update`, `toggleActive`, `remove` and `resetPassword`
- [x] **02 lint/test** — unit tests for every refusal and allowed case, controller tests that toggle-active and remove forward the actor, and a PostgreSQL integration test
- [ ] **03 prose**
- [ ] Not a fix

Rule or test path: `backend/src/users/users.service.ts` (`assertMayManageAdminAccount`), `backend/src/users/users.service.spec.ts`, `backend/src/users/users.controller.spec.ts`, `backend/src/users/users.privilege-escalation.int.spec.ts`

- [x] Added one entry file under `docs/bug-rules/` (`2026-11-27-protect-admin-accounts.md`)

## Acceptance evidence

```text
$ npx jest src/users/users.service.spec.ts                     # RED: 4 refusals failed before the change → GREEN
$ users.privilege-escalation.int.spec.ts on PostgreSQL 17      # RED without the fix (1 failed) → GREEN 8/8; owner row unchanged
$ controller mutation: dropping the actor from toggle-active   # the new controller test fails
$ remove: RED (ordinary ADMIN removing another ADMIN succeeded) → GREEN; controller mutation dropping the actor fails
$ backend full jest on a fresh PostgreSQL 17                    # 277 suites, 5405 tests passed
$ npx tsc --noEmit -p tsconfig.build.json                       # clean
$ npm run lint:ci (backend)                                     # 0 errors
$ independent verifier (master vs HEAD, 90 service cells + controller wiring):
    changed cells = update/toggleActive by an ordinary ADMIN, a CASHIER (service-only; the route requires ADMIN)
    or a missing actor against the primary owner, another ADMIN or a leftover OWNER → 403, zero writes;
    all 30 resetPassword cells identical to master, messages included
```

Gentle AI native review: approved and acknowledged (risk + reliability). The follow-up commits (required actor, controller tests, full-row compare, removal) are listed below with their own assessment.

## Semáforo (suggested)

- [ ] **Verde**
- [ ] **Amarillo**
- [x] **Rojo** — authorization (user management)

> Agents never merge. An agent opens the PR and leaves the merge to a human.

Out of scope (follow-up): `GET /users` does not return each member's role, so the team screen cannot yet hide the Editar / Desactivar / Restablecer actions that an ordinary admin is no longer allowed to use. Until then the server answers 403, the same way password resets already did.
