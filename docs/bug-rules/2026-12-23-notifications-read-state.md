---
date: 2026-12-23
layer: "02"
title: The bell did not refresh, forgot what was unread and rang for a changed number
source: "User report and code map (odd/tasks/ui-mejoras.md, S46)"
pr:
paths:
  - frontend/src/components/providers/QueryProvider.tsx
  - frontend/src/components/alerts/read-notices.ts
  - backend/src/alerts/alerts.logic.ts
tests:
  - frontend/src/components/providers/QueryProvider.test.tsx
  - frontend/src/components/layout/AlertCenter.test.tsx
  - frontend/src/hooks/useAlerts.test.tsx
  - backend/src/alerts/alerts.logic.spec.ts
---

Three causes. The feed is derived on the server from other modules' data and no
change in the app invalidated it, so the bell showed old facts until the next
poll. The read mark hung on a revision that held stock quantities, so selling one
more unit of an already low product made the notice unread again. And opening the
panel marked everything as read, so nothing stayed pending. A mark also survived
a solved problem, which muted its return.

Now every successful mutation invalidates `["alerts"]` from the QueryClient, the
stock notice is unread only when a product joins the set of ids that was read, a
notice is read when opened or marked, and a mark is forgotten when a complete
answer no longer has its notice (a category the server could not read keeps its
marks).
