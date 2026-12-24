---
date: 2026-12-23
layer: "02"
title: A transient /auth/refresh failure signed the user out
source: "Preview: ThrottlerException 429 and proxy ECONNRESET 500 on /auth/refresh each ended in /login"
paths:
  - frontend/src/lib/api.ts
  - frontend/src/contexts/AuthContext.tsx
tests:
  - frontend/src/lib/api.test.ts
  - frontend/src/contexts/AuthContext.restore.test.tsx
---

`refreshSession()` and the silent restore in `AuthContext` caught every error
alike, so no response, a 429 or a 5xx looked like a dead session: the client
tore it down and went to `/login` while the refresh cookie was still valid. Both
now ask `isTransientFailure` first. A transient failure keeps the session, the
restore retries twice and then offers «Reintentar», and only a refusal signs the
user out. The tests pin both sides.
