---
date: 2026-12-01
layer: "01+02"
title: A subscription-status write boundary blocked the tenant's own password change
source: "odd/tasks/medios.md S2 (medium-severity auth round)"
pr:
paths:
  - backend/src/common/guards/organization-status.guard.ts
  - backend/src/auth/auth.controller.ts
tests:
  - backend/src/auth/auth-body-exposure.int.spec.ts
  - backend/src/common/guards/organization-status.guard.spec.ts
  - backend/src/common/interceptors/organization-status.interceptor.spec.ts
---

`OrganizationStatusInterceptor` is registered globally (`app.module.ts`) and runs
after route authentication, so it can read `request.user.orgStatus`. It rejected
every authenticated non-`GET`/`HEAD` request for an organization in `PAST_DUE`
or `SUSPENDED` — which is what the boundary is for. `POST /api/auth/change-password`
was caught by it too: the route authenticates with `JwtAuthGuard` and writes only
the caller's own credential, so an overdue invoice made the user unable to rotate
a compromised password for as long as the billing dispute lasted. Reads were
already exempt, which is why the org could still see its own billing state and
why nobody noticed the write half.

The boundary now reads route metadata: `AllowWhileOrganizationRestricted()`
(declared in `common/guards/organization-status.guard.ts`) is a
`MethodDecorator` read with `Reflector.get` on `context.getHandler()` alone, so
it exempts exactly the one handler that carries it. Only
`AuthController.changePassword` carries it today. Nothing else changes: `JwtAuthGuard` still authenticates, roles and the
route pipeline are untouched, an unauthenticated `change-password` is still
`401`, every other restricted write — including the sibling
`PUT /api/auth/profile` on the same controller — still answers `403` with the
`PAST_DUE`/`SUSPENDED` body, and the separate policy about whether a suspended
organization may log in, refresh or switch organization is not touched.

Why this layer: a per-route opt-in cannot grow by accident the way a method
whitelist or a path list can, and an unmarked route keeps the previous
behaviour, so the exemption is visible in the diff of the route it protects.
The regression is pinned at two levels.
`auth-body-exposure.int.spec.ts` boots the real `AppModule`, flips a fixture
organization to `PAST_DUE`/`SUSPENDED` after signing in, proves the password
change answers `201` and that the new credential actually signs in, and proves
the sibling profile write, an ordinary business write and an unauthenticated
change still fail. `organization-status.guard.spec.ts` pins the metadata
semantics (allowed on the marked handler, still blocked on the unmarked sibling
of the same controller, and on any write without the metadata) and
`organization-status.interceptor.spec.ts` pins the wiring through the globally
registered interceptor.
