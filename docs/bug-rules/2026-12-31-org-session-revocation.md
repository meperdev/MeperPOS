---
date: 2026-12-31
layer: "02"
title: Suspending an organization revokes only that organization's sessions
source: "Issue #112; odd/tasks/112-org-session-revocation.md S3, S6"
pr:
paths:
  - backend/src/auth/auth.service.ts
  - backend/src/admin/admin.service.ts
  - backend/src/billing/billing.scheduler.ts
tests:
  - backend/src/auth/auth.session-access.int.spec.ts
  - backend/src/admin/admin.service.spec.ts
  - backend/src/billing/billing.scheduler.spec.ts
  - backend/src/billing/subscription-lifecycle.int.spec.ts
---

Suspending an organization used to bump `User.tokenVersion` for every member
and revoke every refresh token those users owned. A member who also belonged
to another organization lost that unrelated session too.

`AuthService.revokeOrganizationTokens` now runs inside the caller's suspension
transaction (the admin status update and the billing scheduler both pass
their transaction), locks the distinct owners of live refresh rows scoped to
that organization in stable order with `lockSessionWriter`, and revokes only
those rows (`organizationId` + `revokedAt: null`). It never advances
`User.tokenVersion`. Account-wide revocation (password change, explicit
organization switch) remains a separate, deliberate path.

The regression test logs one multi-organization user into A and B, suspends A
through `AdminService`, and asserts A's access and refresh tokens fail while
B's access token still reads and its refresh session rotates into B; a second
test proves that changing the password ends the account's old sessions in both
organizations.
