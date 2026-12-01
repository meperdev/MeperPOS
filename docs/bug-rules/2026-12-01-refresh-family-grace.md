---
date: 2026-12-01
layer: "01+02"
title: Refresh reuse grace recovered any user-wide active session, crossing session and organization boundaries
source: "AUDIT-FINDING-001 (docs/sdd/audit/audit-findings.md), odd/tasks/graves-sesion.md S1"
pr:
paths:
  - backend/prisma/schema.prisma
  - backend/src/auth/auth.service.ts
  - backend/src/auth/auth.constants.ts
tests:
  - backend/src/auth/auth.refresh-grace.spec.ts
  - backend/src/auth/auth.refresh.int.spec.ts
---

The 60-second concurrent-tab reuse grace existed so that a tab whose refresh
cookie a sibling tab's rotation had just revoked was not killed with a 401.
Its replacement lookup asked only for "an active row of the same `userId`
created in the last 60 seconds" — no session lineage, no organization, and no
bound on the deadline it granted. A revoked token from a session in
organization A could therefore be replayed while any newer session of the same
user was active and come back with organization B's credentials, and a family
that kept rotating stretched the original token's deadline indefinitely.

`RefreshToken` now carries a nullable `familyId` (additive migration
`20261201100000_refresh_token_family`, index only — no unique constraint) that
identifies one issuance chain: a login, organization selection or password
change starts a random family, and every rotation persists the predecessor's
family (or `row.id` for a legacy row) on both the revoked predecessor and its
successor, recording the resolved organization on the predecessor when the
legacy row had none. The grace selector now requires that same family, the same
`organizationId` and a still-valid successor, measures the window from the
presented row's own `revokedAt` (the original rotation) instead of the newest
row's `createdAt`, rejects a presented row that is already past its own
`expiresAt`, and fails closed for a revoked row with no family — a pre-family
row cannot prove lineage. Rotation-caused revocation is still the only cause
that refills, so logout and global revocation remain terminal (SEC-005), and
the platform `SUPER_ADMIN` null organization is preserved.

`backend/src/auth/auth.refresh-grace.spec.ts` pins the cross-session and
cross-organization replay, the family-less revoked row, the stretched deadline,
the expired presented row, the legacy-row lineage acquisition and the preserved
logout/expiry guarantees against mocked Prisma delegates, so the whole selector
is checked in unit tests as well as in `auth.refresh.int.spec.ts`.
