---
date: 2026-11-25
layer: "01+02"
title: Keep refresh rotation and logout within one session
source: "MeperPOS modular Auth audit A1 and A2"
paths:
  - backend/prisma/schema.prisma
  - backend/src/auth/auth.service.ts
tests:
  - backend/src/auth/auth.refresh.int.spec.ts
---

Refresh grace previously looked for another active token belonging to the same
user. That could renew or rotate an unrelated session. Logout only revoked the
presented row, so it could miss an active successor during a concurrent refresh.

Rotations now keep an opaque family ID and claim the current row and issue its
successor in one PostgreSQL transaction. Logout takes the same family lock and
revokes that family's active token, even when the browser presents an unexpired
rotated predecessor. The shorter grace window permits renewal only inside the
same family; it does not limit logout. The integration tests cover independent
sessions in the same and different organizations, and overlap with logout.

The migration is additive: an active legacy row can still refresh as its own
root. Previously rotated legacy rows cannot be linked safely, so grace does not
infer their successors. Apply the migration before serving with the new code;
old instances do not enforce family isolation during a mixed-version rollout.
Access JWTs and revoke-all behavior are unchanged.
