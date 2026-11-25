---
date: 2026-11-25
layer: "02"
title: Do not silently restore after an unconfirmed logout
source: "MeperPOS modular Auth audit A3"
paths:
  - frontend/src/lib/session-intent.ts
  - frontend/src/contexts/AuthContext.tsx
  - backend/src/common/guards/cookie-csrf.guard.ts
tests:
  - frontend/src/contexts/AuthContext.session.test.tsx
  - frontend/src/lib/api.test.ts
  - backend/src/auth/auth-body-exposure.int.spec.ts
---

Logout previously discarded request errors, and the next page load could use
an intact refresh cookie to sign back in. The browser now records non-secret
logout intent before sending the request. It leaves locally immediately, blocks
automatic renewal and late refresh results, and offers a manual retry until the
server acknowledges the request or the operator explicitly signs in again.

Cookie-writing logout, refresh, and sign-in requests are ordered across
cooperating same-origin tabs with Web Locks, or within one tab when Web Locks
are unavailable. A queued retry checks that its intent is still current before
sending. No sign-out marker is an API credential or proves server revocation
while offline. Without writable storage, intent is retained only in memory.

When a previous logout applied its Set-Cookie headers but the response was
lost, the retry may arrive with no auth cookies or token. That request is an
idempotent acknowledgement: no revocation call and no Set-Cookie. A partial
cookie set or a legacy token still requires the existing CSRF checks.
