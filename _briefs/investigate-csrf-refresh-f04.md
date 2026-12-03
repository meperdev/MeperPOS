# Investigate F04: POST /api/auth/refresh → 403 CSRF (investigation only)

Work only in this worktree: `/home/meper/Projects/MeperPOS-worktrees/test-exploratory-agent` (branch `test/exploratory-agent`, PR #389). Do not touch the main checkout (`feat/multisedes`), any other worktree, or the dev Postgres `postgres-db` on port 5432 / `inventario_db`. Sibling agents are working in other worktrees in parallel.

Disk is tight (~4.9 GB free, 98%). Check `df -h /` first. If under 3 GB free, stop and report — do not npm install or download browsers. Reuse existing `node_modules`, `.next`, `backend/dist`, and Playwright Chromium already on disk.

## Finding

F04 in `e2e/exploratory/reports/2026-11-22T04-24-13/REPORT.md` (and `findings.json`):

- On `/login`, `POST /api/auth/refresh` returned 403: `{"code":"FORBIDDEN","message":"CSRF token mismatch","requestId":"f01e5d85-6ac0-4114-8458-20a3b891b518"}`
- The same run then recorded 16 unexpected 401s on authenticated GETs (F09, F14–F26, F37, F38: dashboard, products, categories, customers, sales, reports).
- The explorer already ignores 401 on `/api/auth/refresh` and `/api/auth/me` *before sign-in* (`e2e/exploratory/lib/session.mjs`); it does **not** ignore a 403. CSRF middleware lives at `backend/src/common/guards/cookie-csrf.guard.ts`; refresh at `backend/src/auth/auth.controller.ts` and `backend/src/auth/cookies.helper.ts`.

## Your job (narrow)

Reproduce against the isolated e2e stack only (Postgres `127.0.0.1:55433`, apps `3100`/`3101` — the stack helper in `e2e/scripts/stack.mjs` / `cd e2e && npm run explore` or a minimal Playwright/curl script against that stack). Check those ports first; if they are already in use by someone else, do not kill their processes — stop and report. Tear the Playwright DB/stack down when you finish. Never talk to port 5432.

Determine whether F04 is:

**(a) a real auth/CSRF bug users can hit** — e.g. token refresh after access-token expiry breaks the session because the CSRF cookie/header is missing, mismatched, or not sent on `/api/auth/refresh`; or

**(b) an artifact of how the explorer handles cookies/headers** — e.g. the app probes refresh on `/login` with no session, the server correctly returns 403 instead of 401, and the later 401s are a consequence of the explorer's cookie/header handling (or unrelated).

Show evidence, not guesses:

1. Request/response headers for the failing `POST /api/auth/refresh` (cookies sent, CSRF header/cookie names and values, origin, status, body).
2. The exact CSRF middleware code path that rejected it.
3. A minimal repro (curl, a tiny Playwright script, or a stepped login → wait-for-expiry → refresh). Compare a normal browser login refresh vs the explorer's first request on `/login`.

## Do not

- Do **not** change product code (backend/frontend).
- Do **not** merge, push, or file GitHub issues.
- Do **not** rewrite the explorer unless the verdict is (b) **and** the fix is a trivial, clearly scoped change (e.g. also ignore 403 on pre-signin `/api/auth/refresh`). If you make that trivial explorer-only commit on this branch, say so and do not push. If the explorer fix is not trivial, propose it and leave the tree clean.

## When finished, print

1. Verdict: **(a) real bug** or **(b) explorer artifact**, in one sentence.
2. Evidence (headers, middleware path, minimal repro, whether the 16 401s are caused by F04).
3. Affected users/flows, if real; or why a real user would not see it, if artifact.
4. Proposed fix + trust-stack layer (01 types/validation, 02 lint/test, 03 AGENTS.md) + regression test plan (or the explorer fix, if artifact).
5. Effort estimate. Commands you ran and exit codes. Whether you committed anything.
