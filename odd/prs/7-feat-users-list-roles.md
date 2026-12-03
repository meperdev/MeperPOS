Title: feat(users): show each member's role and hide admin actions the caller cannot use
Base: master · Head: feat/users-list-roles

URL: https://github.com/meperdev/MeperPOS/pull/413
## What and why

#412 lets only the primary owner (or a SUPER_ADMIN) edit, deactivate, reset or remove an admin-rank account. The team screen still offered those buttons to every admin, because `GET /users` did not say who is an admin, and anyone else then got a 403.

- `GET /users` returns each member's `role` and `isPrimaryOwner` in the caller's organization; only that organization's membership is read.
- The team screen shows the role badges it already knew how to draw. The primary owner reads as **Propietario**.
- For an admin who is not the primary owner, Desactivar, Editar, Restablecer contraseña and Eliminar are hidden on admin-rank accounts (ADMIN, a leftover OWNER, the primary owner). Sedes stays, and cashiers and inventory users stay fully manageable.

This is display only. The rule itself lives in the API (#412).

## Trust stack

- [x] Not a fix (feature)

## Acceptance evidence

```text
$ npx jest src/users/users.service.spec.ts      # RED: findAll returned no role → GREEN
$ npx vitest run src/components/users           # RED: admin actions visible to a non-owner admin → GREEN (13 tests)
$ backend full jest on PostgreSQL 17             # 277 suites, 5406 tests passed
$ frontend npx vitest run                         # 230 files, 2400 tests passed
$ npm run lint:ci                                 # backend 0 errors, frontend 0 errors
$ npx tsc --noEmit (frontend)                     # clean
```

Gentle AI native review: assessed as medium, no review required.

## Semáforo (suggested)

- [ ] **Verde**
- [x] **Amarillo** — UI change on the team screen plus an additive API field
- [ ] **Rojo**

> Agents never merge. An agent opens the PR and leaves the merge to a human.

