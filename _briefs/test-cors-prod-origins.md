# Regression guard: prod login CORS_ORIGIN must include required frontend origins

Work only in this worktree: `/home/meper/Projects/MeperPOS-worktrees/cors-prod-origins` (branch `test/cors-prod-origins`, from fresh `origin/master` at `36bd4dc`, merge of PR #396). `backend/node_modules` and `frontend/node_modules` are already hardlinked; **do not npm install / npm ci**, and add no npm dependencies anywhere. Do not touch the main checkout (`/home/meper/Projects/MeperPOS`, branch `feat/multisedes`), any other worktree, or the dev Postgres on port 5432. Do not run `npm run db:up`/`db:down`. Do not change Railway, Vercel, or any production env/config/hosting. Disk: ~25 GB free; check `df -h /` before heavy steps and delete any `.next`/`dist` you create.

**Push safety:** this branch has **no upstream**. When you push, use exactly:
`git push -u origin HEAD:test/cors-prod-origins`
Never push to `master`. No force push. No merge. No auto-merge. No GitHub issues. No branch-protection changes. Do not open the PR (Kiroi will open it).

## Why

On 2026-11-22 production login from the PWA failed with `403 Cross-origin login rejected`. Root cause (already confirmed, do not re-litigate or change prod):

- SEC-007 (PR #380) added `CookieCsrfGuard.isPreAuthOriginAllowed` in `backend/src/common/guards/cookie-csrf.guard.ts`. `POST /api/auth/login` and `/api/auth/register` require the request `Origin` to be in `resolveAllowedOrigins(process.env)` (`backend/src/config/allowed-origins.ts`), which is the comma-separated `CORS_ORIGIN` env var (trimmed), or localhost defaults if unset. Exact string match.
- Railway `meperpos-api` / production `CORS_ORIGIN` had only `https://pos.mepersoft.app`.
- The PWA frontend is `https://pos-pwa.mepersoft.app`. Login from that Origin was rejected.
- Santiago then approved setting prod `CORS_ORIGIN` to `https://pos.mepersoft.app,https://pos-pwa.mepersoft.app` (he explicitly excluded `meperpos.vercel.app`). That change is already live. This PR is only a **regression guard** so a missing required prod origin cannot silently break login again.

## Plan first

Before writing code, write a short plan covering: where the committed required-origins list lives, how unit tests hook into existing specs, whether you add trailing-slash/whitespace normalization (and why it does not loosen security), how the prod probe stays non-flaky and is **not** a required check, and the bug-rule file name. Then implement.

## Design (adjust to repo conventions; do not invent a second allowlist mechanism)

1. **Committed list of required production frontend origins**, currently:
   - `https://pos.mepersoft.app`
   - `https://pos-pwa.mepersoft.app`
   No trailing slashes, no `meperpos.vercel.app`. Keep the list easy to edit (e.g. a small exported constant next to `resolveAllowedOrigins`, or a tiny JSON next to it). Document in a short comment that this is the known prod frontend set and must stay in sync with real prod frontends; it is **not** a substitute for `CORS_ORIGIN`.

2. **Unit tests** (extend existing files; don't create a parallel stack):
   - `backend/src/config/allowed-origins.ts` currently has no dedicated spec — add `allowed-origins.spec.ts` (or equivalent) for `resolveAllowedOrigins`: empty/unset → localhost defaults; comma-separated list; **whitespace** around entries; and **trailing-slash** behavior. If you add normalization, pin it with tests (leading/trailing spaces stripped, trailing slashes stripped on configured origins so they match a browser `Origin`). If you decide not to normalize trailing slashes, test the current exact-match behavior so it is explicit. Do not loosen the allowlist (no wildcards, no automatic addition of required origins into `CORS_ORIGIN` at runtime).
   - Extend `backend/src/common/guards/cookie-csrf.guard.spec.ts` (it already covers localhost allowed, missing Origin, and `https://evil.example` rejected). Add cases that, with `CORS_ORIGIN` set to the two required prod origins, login is allowed from each of them and still rejected from a foreign origin. Cover trailing-slash / whitespace on the env value if you implement normalization.

3. **Startup warning (preferred, plus tests) and/or a scheduled probe:**
   - **Boot warning only, never crash prod.** If `NODE_ENV=production` and `CORS_ORIGIN` is set but missing any required origin, log a clear warning naming the missing origin(s). If `CORS_ORIGIN` is unset in production, warn that defaults are localhost-only. Do **not** `process.exit` or throw for this. Hook it near existing startup validation (`backend/src/main.ts` / `validateJwtSecretOrExit` style) in a small testable function.
   - **Scheduled / manual CI probe** that hits production login with each required Origin and **fails only on** `403` with message `Cross-origin login rejected`. Use fake credentials only (e.g. `probe@example.com` / `not-a-real-password`). Expect `401 Invalid credentials` (or any non-403 auth failure) as success for this check. Keep it non-flaky: retry a couple of times on network/5xx/timeouts; if the API is unreachable after retries, emit a warning and **do not** fail the job as if CORS were broken (exit 0 or a distinguished skip). Two POSTs max per run after retries, to respect the login rate limit (5/min). Public URL: `https://meperpos-api.up.railway.app/api/auth/login`. No secrets. Workflow: `schedule` (daily is enough) + `workflow_dispatch`. It must **not** become a required check: do not touch branch protection; do not add this job to `.github/workflows/ci.yml`. Pin action majors if you need checkout/node; prefer a tiny repo script + `curl` on the runner. Validate YAML with actionlint if you can without installing system packages.

4. **Bug-rule entry** at `docs/bug-rules/2026-11-22-cors-origin-pwa.md` following `docs/bug-rules/_TEMPLATE.md` (required `date` and `layer`). Use today's date `2026-11-22`. Layer is `"02"` if this PR is tests + probe + warning only, or `"01+02"` if you also change resolver/guard behavior (normalization). Leave `pr:` empty. Title/body should state: prod PWA login was rejected because `CORS_ORIGIN` lacked `https://pos-pwa.mepersoft.app`; the required-origins list + tests + probe/warning now catch that. Mention paths and tests.

5. Optional one-line pointer in `AGENTS.md` only if there is an existing nearby section where it belongs; do not rewrite docs.

## Acceptance (paste real commands and exit codes)

- Focused tests for allowed-origins and the CSRF login-origin cases green.
- `cd backend && npm test -- --testPathPattern='allowed-origins|cookie-csrf.guard'` (or the equivalent already used in this repo) green.
- `cd backend && npm run lint:ci` green.
- If you added a workflow: actionlint (or a YAML parse) on that file.
- Show the required-origins list and a dry-run or local invocation of the probe script if it can run safely (fake creds against prod is OK; it should now get 401, not 403). Do not use real credentials. Do not change prod config.

## Finish

Commit on `test/cors-prod-origins` with a focused message (e.g. `test: guard required prod CORS origins for login`). You may push with `git push -u origin HEAD:test/cors-prod-origins` (normal push, no force). **Do not open the PR, do not merge, no auto-merge, no GitHub issues, no branch-protection changes, no Railway/Vercel changes.**

Print at the end:
1. The plan/decisions.
2. Files changed and what each does.
3. Acceptance evidence (commands + exit codes), including probe dry-run if any.
4. Commit SHA, pushed or not, `df -h /` at the end, anything skipped.
