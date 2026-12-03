# Fix: csrf_token must last as long as refresh_token

Work only in this worktree: `/home/meper/Projects/MeperPOS-worktrees/fix-csrf-cookie-lifetime` (branch `fix/csrf-cookie-lifetime`, created from fresh `origin/master` at a52b23f). Do not touch the main checkout (`feat/multisedes`), any other worktree, or the dev Postgres `postgres-db` on port 5432 / `inventario_db`. Sibling agents are working in other worktrees; if ports 3100/3101/55433 are in use, do not kill those processes — skip or postpone the Playwright run and say so.

Disk is tight (~3.8 GB free, 98%). Check `df -h /` first. If under 3 GB free, stop and report. **Do not npm install / npm ci in backend or frontend** — `node_modules` are already hardlinked from another worktree with an identical package-lock. If you need e2e, `npm ci` only inside `e2e/` (small) or reuse Playwright Chromium already at `~/.cache/ms-playwright`. Do not download browsers. Do not copy `.next`.

## The bug

`csrf_token` is a session cookie (no `maxAge` in `backend/src/auth/cookies.helper.ts` `buildAuthCookies`, around lines 89-91). `refresh_token` has `maxAge: REFRESH_TTL_MS` (7 days, path `/api/auth`). After a browser restart that drops session cookies, `POST /api/auth/refresh` carries `refresh_token` but no CSRF cookie/header. `CookieCsrfGuard` (`backend/src/common/guards/cookie-csrf.guard.ts`) returns 403 `CSRF token mismatch` before the refresh handler runs, and `AuthContext.restoreSession` sends the user to `/login` even though the 7-day session is still valid.

This is a real product bug, confirmed against the isolated e2e stack. A context holding only `refresh_token` got three 403s and ended on `/login`.

## Your job (narrow, layer 01 + 02)

Prefer this fix, not the Origin-allowlist alternative, unless you find a concrete reason not to (if so, report it and stop before changing the guard):

1. **Layer 01.** Give `csrf_token` the same `maxAge` as `refresh_token`, from one shared exported constant (`REFRESH_TTL_MS`, currently a private `const` in `cookies.helper.ts`). Update the comment that today says the CSRF cookie is "session-scoped". Keep SameSite, secure, httpOnly, and path semantics unchanged (`csrf_token`: `httpOnly: false`, `path: '/'`). Also clear `csrf_token` on logout consistently (`buildClearedAuthCookies` / `clearAuthCookies` already list it; keep path / sameSite / secure / httpOnly aligned so the browser actually removes it). Do not change the CSRF guard, the refresh controller, or frontend auth unless a one-line comment is required.

2. **Layer 02 tests.**
   - In `backend/src/auth/cookies.helper.spec.ts`: replace the current assertion `csrf?.options.maxAge` is `undefined` ("session-scoped") with an assertion that `csrf_token` and `refresh_token` share the same `maxAge` (`REFRESH_TTL_MS`). Keep the JS-readable / path `/` checks. Assert logout/clear still includes `csrf_token` with the same path and httpOnly as when it is set.
   - In `backend/src/auth/auth.refresh.int.spec.ts`: (a) refresh with a valid refresh cookie **and** the CSRF cookie persisted (as after a browser restart once the cookie has maxAge) returns 201; (b) a valid refresh cookie **without** the CSRF cookie/header still returns 403 (CSRF protection must not be weakened).
   - Playwright: login, drop session-only cookies (no Max-Age / Expires — after the fix `csrf_token` must survive this), reload `/dashboard`, still logged in. If adding this to the existing smoke suite is heavy (disk, stack time), put it in a focused e2e spec and say so. Never talk to port 5432; use the isolated stack (55433 / 3100 / 3101) and tear it down when finished.

3. **Acceptance.** The new lifetime / "drop session-only cookies" test must fail on pre-fix code and pass after the fix. Show that evidence. Then `cd backend && npm run lint:ci` and the relevant backend tests (cookies.helper.spec, auth.refresh.int.spec, and the new e2e if you added it). Also `cd frontend && npm run lint:ci` (no product frontend change expected, but confirm). Do not run the full backend suite if it would need the dev DB on 5432; int/e2e tests must use their usual isolated test DB, never `inventario_db`.

4. Append **one new row at the bottom** of `docs/bug-rule-log.md` (do not edit earlier rows). Leave the PR link blank or TBD; it will be filled after the PR is opened. Date 2026-11-21, layer 01 (with 02 tests).

5. Commit on this branch with a focused message (e.g. `fix(auth): persist csrf_token for the same lifetime as refresh_token`). You may push `fix/csrf-cookie-lifetime` to origin (normal push, no force). **Do not open the PR, do not merge, no auto-merge, no GitHub issues.** I will open the PR with `semaforo:rojo` and `trust:01-codebase`.

## When finished, print

1. What changed (files, the shared constant, logout behavior).
2. Why you kept or rejected the Origin-allowlist alternative.
3. Acceptance evidence: the failing pre-fix run and the passing post-fix run (commands + exit codes).
4. lint:ci and test results.
5. Whether you added a focused e2e spec or a smoke test, and whether the stack was torn down.
6. Commit SHA, whether you pushed, disk free at the end. Anything you skipped.
