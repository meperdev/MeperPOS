---
date: 2026-12-01
layer: "01+02"
title: Logout left the session's access JWT valid for its full 30 minutes
source: "odd/tasks/medios.md S1 (medium-severity auth round)"
pr:
paths:
  - backend/src/auth/auth.constants.ts
  - backend/src/auth/auth.service.ts
  - backend/src/auth/jwt.strategy.ts
tests:
  - backend/src/auth/auth.session-access.int.spec.ts
  - backend/src/auth/jwt.strategy.spec.ts
  - backend/src/auth/auth.service.spec.ts
---

`POST /api/auth/logout` ended the refresh-token family but never touched the
access JWT that the same session had already been handed. `ACCESS_TOKEN_TTL_SECONDS`
is 30 minutes, so a logged-out tab — or anyone holding that bearer — kept
reading every authenticated route with `200` until the token's own `exp`, and
the only state the guard compared was `User.tokenVersion`, which logout
deliberately does not bump (bumping it would close the user's other sessions).

Access tokens now carry the refresh-token family they were minted for
(`ACCESS_SESSION_CLAIM`, `sessionId`), and `JwtStrategy.validate` refuses a
token whose family has no live row: `RefreshToken` with the same `familyId`
and the token's own `userId`, `revokedAt: null` and `expiresAt > now`. The
family is the session, so the three writers keep working unchanged in meaning:
`logout()` closes the family it was presented (its `updateMany` over
`familyId, revokedAt: null` is now what revokes the access token), `login`,
`selectOrg` and `changePassword` start a new family with a fresh pair (and the
last two still bump `tokenVersion`), and rotation — including the 60-second
concurrent-tab grace — keeps the same family, so a tab that rotated a moment
ago stays authorized and a logout after rotation still kills the token minted
before it. The grace path had to pass the surviving row's family into
`generateTokenPair` (`bindSessionFamily` adopts `row.id` for a pre-family row,
exactly as `claimAndIssue` already did), because a re-signed pair naming a
family no row has would fail closed on its first request.

The check is one indexed point lookup (`@@index([familyId])` already existed, so
no migration) issued in parallel with the existing user read, and it is bound
to `payload.sub`, so one user's family id can never validate another user's
token. A token without the claim is refused before any database work: the claim
was introduced with this change, the remaining life of an older token is at
most one access TTL, and the client's documented 401 path (refresh the cookie
once, retry) replaces it with a bound pair — so no unchecked compatibility
window is left open and a logged-out session cannot hide in one.
`auth.session-access.int.spec.ts` drives the real HTTP boundary for the rule
itself (logout kills only its own session, rotation keeps the session and a
later logout still kills the pre-rotation token, organization switch
re-binds, SuperAdmin sessions are revocable, a claim-less token is refused and
one refresh recovers it) and pins the preserved behaviors (token version,
membership removal). `jwt.strategy.spec.ts` pins the guard's ordering and the
exact liveness predicate, and `auth.service.spec.ts` pins that the signed claim
names the row that keeps the session alive.
