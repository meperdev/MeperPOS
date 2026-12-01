---
date: 2026-12-01
layer: "01+02"
title: Refresh rotation was not atomic, so concurrent refreshes could mint two chains and a logout could be overtaken
source: "AUDIT-FINDING-001 (docs/sdd/audit/audit-findings.md), odd/tasks/graves-sesion.md S2"
pr:
paths:
  - backend/prisma/schema.prisma
  - backend/prisma/migrations/20261201100000_refresh_token_family/migration.sql
  - backend/src/auth/auth.service.ts
tests:
  - backend/src/auth/auth.refresh-rotation.spec.ts
  - backend/src/auth/auth.service.spec.ts
  - backend/src/auth/auth.refresh.int.spec.ts
---

Refreshing a session used to be two independent round trips: `refresh()` read
the presented row, then `rotateActiveRow` revoked it by id and only afterwards
created its successor with a separate `create`. Nothing serialized those steps,
so two tabs presenting the same row could each revoke it — the second `update`
rewrote an already-revoked row — and each create a replacement, leaving two live
chains. A `logout` that committed between the revoke and the create was equally
unobserved: rotation still answered with fresh cookies after the session ended,
and a later replay could be refilled by the 60-second concurrent-tab grace
through any other live row of the same user.

`RefreshToken` now carries the nullable `familyId` from
`20261201100000_refresh_token_family` (additive, index only), so a chain has an
identity on both its revoked predecessor and its successor (shared with the
independent grace-scoping fix; the migration is identical in both and must land
once). Login, organization switch and password change start a fresh family, a
rotation persists its predecessor's, and a legacy row adopts its own `id` when
first rotated, so lineage is never guessed.

Rotation and logout now run in one `ReadCommitted` interactive transaction that
first takes the same user-scoped transaction lock:
`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('meperpos:auth:refresh:<userId>', 0))`.
The key is a parameterized bigint and the statement selects a constant, never
the function's void result. An advisory lock, not a `User` row lock, because
`revokeOrganizationTokens` already touches `RefreshToken` before `User`; locking
the user row would invert that order and deadlock against a revocation.

Under that lock `refresh()` re-reads the **presented** row — never a row a grace
lookup picked outside the transaction, which is why a family revocation that
committed in between is now observed — and re-checks its cause. Logout and
revoke-all remain final. Concurrent tabs still get rotation grace, but only for
the exact successor of the presented row: its bearer is derived as HMAC-SHA512
of `JWT_SECRET`, a domain-separated prefix and the presented raw (80 hex), only
its sha256 is stored, and the grace path re-derives it under the lock, matches
that hash with the same user, family and organization, and re-signs the pair
with no claim and no create. Both tabs get the same value, no other session is
inherited, anything unprovable (a pre-change rotated token included) fails
closed, and the claim also binds the resolved organization to the predecessor.
The claim is a conditional
`updateMany({ where: { id, revokedAt: null } })` and the successor is created
with the same delegates: zero matches means no credentials, and a failed create
rolls the claim back.

`logout()` takes the same lock, re-reads the presented row and ends its family:
active rows are revoked with cause `logout`, and rows an earlier rotation
revoked are re-caused `logout` while keeping their original `revokedAt`, so the
grace path — which only refills `rotated` — cannot reopen a closed session.
Other families are untouched. For a pre-family row, only that entry point is
closed, with a conditional update that keeps any committed explicit revocation.
`revoke-all` semantics are unchanged.

`backend/src/auth/auth.refresh-rotation.spec.ts` pins the protocol with one
in-memory stand-in whose `$transaction` serializes callbacks over a draft that
commits only on success: a presented family revoked after the outside lookup
(the regression), grace repeating the stored successor without mutation, two
simultaneous refreshes receiving that same successor while a newer unrelated
session is ignored, a claim that matches nothing, rollback on a failed create,
and logout after a committed rotation. `auth.refresh.int.spec.ts` keeps the
real-database grace and organization-preservation coverage.
