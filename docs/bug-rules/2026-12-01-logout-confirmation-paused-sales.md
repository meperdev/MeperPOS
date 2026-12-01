---
date: 2026-12-01
layer: "02"
title: Logout reported success before the server answered, and left the signed-out user's POS drafts behind
source: "Medium-severity auth audit, round 1 items 3 and 5"
pr:
paths:
  - frontend/src/contexts/AuthContext.tsx
  - frontend/src/hooks/usePausedSales.ts
tests:
  - frontend/src/contexts/AuthContext.session.test.tsx
  - frontend/src/hooks/usePausedSales.test.tsx
---

`AuthContext.logout` fired `POST /auth/logout` with `void ... .catch(() => undefined)`
and tore the client session down in the same tick, unconditionally. Two things
followed from that. A logout the server rejected still looked finished: the
in-memory access token, the user display cache, the SuperAdmin organization
scope and the whole React Query cache were gone and the operator stood on
`/login`, while the refresh family behind the httpOnly cookie was still live, so
a reload silently signed the same session back in with no way to tell what
happened. And `logout` never touched the paused POS drafts, whose storage key is
`pos_paused_sales:` + `[userId, organizationId, siteId]`: those drafts reappeared
when the same cashier signed in again. The existing user scope already hid them
from other users.

Local teardown now waits for the server to confirm sign-out.
`logout` still returns `void` — every existing call site (`Sidebar`,
`AccountMenu`, the admin layout) keeps calling it synchronously and there is no
pending UI — but internally it awaits the request. On failure it reports through
the existing error-toast path (`No se pudo cerrar la sesión. Intenta de nuevo.`)
and leaves the session, the caches and the drafts exactly as they were, so the
operator can retry or keep working. Only a resolved request runs the teardown:
`clearSessionState()`, `queryClient.clear()`, `setUser(null)`, then `/login`.

Draft cleanup lives with the module that owns the key format.
`clearPausedSalesForUser(userId)` in `usePausedSales.ts` walks storage and removes
only keys whose scope is the three-string tuple `[userId, organizationId, siteId]`
with this user's id, so the drafts are dropped in every organization and site of
that exact user. Other users' saved carts, malformed keys, and the ownerless
legacy `paused_sales` store are left byte-identical; the stored draft values are
never parsed. The hook and cleanup share the prefix constant, and a regression
test checks cleanup against a key written by the hook.

`AuthContext.session.test.tsx` pins the failure path (no teardown, error toast,
no `/login`), the in-flight window (nothing cleared until the request settles),
and the successful transaction (identity, PWA record and query cache gone,
`/login`, only the signing-out user's drafts removed, foreign, malformed and
legacy keys preserved). `usePausedSales.test.tsx` pins the cleanup against a draft
the hook actually wrote.
