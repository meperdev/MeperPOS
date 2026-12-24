---
date: 2026-12-24
layer: "02"
title: Work started by one user was saved under another one on the same browser
source: "S52: the access token is per tab but the refresh cookie is per browser"
paths:
  - frontend/src/lib/api.ts
  - frontend/src/lib/session.ts
  - frontend/src/components/layout/SessionChangedNotice.tsx
  - frontend/src/app/pos/page.tsx
tests:
  - frontend/src/lib/api.test.ts
  - frontend/src/components/layout/SessionChangedNotice.test.tsx
  - frontend/src/contexts/AuthContext.changed-session.test.tsx
  - frontend/src/app/pos/page.behavior.test.tsx
---

A 401 made the client refresh with the cookie of whoever had signed in last,
keep that token and send the same body again, so A's expense was saved as B's.
A background read could swap the token too, and the next write went as B with no
401 at all. The refresh now adopts a token only if its `sub` is the tab's (or
either one is unreadable). Otherwise the tab stops sending requests, the sign
out included, and asks to reload. A request the client refuses carries a 412 of
its own, so no caller takes it for a reply that got lost.
