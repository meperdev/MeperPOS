# MeperPOS Phase 3 — exploratory "bug bash" agent (test/exploratory-agent)

You are a coding agent working ONLY in this git worktree:

`/home/meper/Projects/MeperPOS-worktrees/test-exploratory-agent`

Branch: `test/exploratory-agent`, from up-to-date `origin/master` (`a52b23f`, merge of PR #388).

The administrator (Kiroi) will verify, commit, push and open a PR. You must NOT commit, push, merge, enable auto-merge, change branch protection, or create any GitHub issues. Do NOT touch other worktrees or the main checkout at `/home/meper/Projects/MeperPOS` (`feat/multisedes` has uncommitted work). Leave changes uncommitted.

## Hard safety: never touch the developer database

Same rule as Phase 2. The dev DB is `backend/docker-compose.yml`: container `postgres-db`, port `127.0.0.1:5432`, database `inventario_db`, volume `postgres_data`. Do not start/stop/migrate/seed/connect to it. Do not run `npm run db:up`/`db:down` from `backend/`.

Reuse the isolated smoke stack:

- `e2e/docker-compose.yml` — container `meperpos-playwright-postgres`, `127.0.0.1:55433`, database `meperpos_playwright`, tmpfs
- Apps on frontend **3100** and backend **3101**
- `e2e/scripts/database-guard.mjs` and `backend/prisma/seed-e2e.ts` already refuse `inventario_db` and port 5432
- Prefer extending/reusing `e2e/scripts/run-smoke.mjs` (or extracting shared start/stop helpers) so explore and smoke share one stack starter

If you cannot run against that isolated stack without risking the dev data, stop and say so.

## Why not Vercel previews (decision already investigated)

Do **not** target Vercel previews for this agent. The frontend's `.env.example` points `NEXT_PUBLIC_API_URL` at a Railway backend (`https://your-backend.up.railway.app/api`). A Vercel preview would talk to a shared/prod-like API, so creating/modifying data is unsafe. The Phase 2 isolated stack is the right target: disposable DB, no real payments or emails.

## Goal

A repeatable "bug bash" that explores MeperPOS like a person and writes a findings report.

It should:

- Click around and navigate edge paths
- Fill forms with odd but realistic inputs (empty required fields, very long strings, unicode, 0 / negative prices or quantities, duplicate SKUs, past dates, etc.)
- Watch the browser console, failed network requests, 4xx/5xx
- Note broken layouts (overflow, obvious overlap) when cheap to detect
- Run axe (`@axe-core/playwright`) on visited pages (serious/critical at least)
- Stay inside a time **and** step budget (recommend ~8–12 minutes wall time and/or a hard cap of ~40–60 actions after login)
- Scope: the 3 smoke flows (login, POS checkout, inventory create) **plus** sales list, settings, and reports. Do not wander into admin-of-all-tenants, WhatsApp linking, payroll, or anything that could send email or talk to a real payment/WhatsApp provider. `STOCK_ALERTS_ENABLED=false` is already how the smoke backend boots — keep that.
- Never perform destructive ops outside the test DB. Never use real payment credentials or production APIs.

## Driver (choose this design unless you find a blocker)

Prefer tools already on this machine. **No new paid APIs or API keys.**

Recommended design (hybrid, repeatable):

1. **Always-on Playwright explorer** in `e2e/` (Playwright 1.65.1 is already a dependency). A scripted-but-exploratory runner that signs in as the e2e seed owner, visits the scoped pages, tries odd inputs, collects console/network/axe/screenshot evidence, and always produces a report. This guarantees coverage and is what `npm run explore` should run.

2. **Optional LLM pass** (`--agent`), local-only: after the stack is up, invoke the user's existing OpenCode subscription (`opencode run --standalone --auto`, do **not** pass `--model`) with a short brief that uses either:
   - the already-configured OpenCode MCP server `browse` (`/home/meper/.local/bin/browse mcp`), or
   - a local `@playwright/mcp` / Playwright MCP pointed at `http://127.0.0.1:3100`
   
   The agent gets the same budget and scope, and appends findings to the same report. If wiring this is fragile, implement the flag, document it, and skip the LLM pass on the first acceptance run rather than blocking the PR — but still ship a working scripted explorer and a real first report.

Do not add a new model provider. Do not require `OPENAI_API_KEY` etc.

## Output

- Reports go under `e2e/exploratory/reports/<date-or-timestamp>/` which **must be gitignored** (add to `e2e/.gitignore`). Include `REPORT.md`, screenshots, and traces/playwright error context when a finding has them.
- Each finding: title, severity (critical/high/medium/low/info), pages/URL, repro steps, evidence (screenshot/trace/console/network/axe), and a **suggested trust-stack layer**: 01 types/boundaries, 02 lint/test, 03 AGENTS.md.
- Also include coverage: list of pages visited, actions taken, budget used, axe summary, even if zero bugs.
- Draft GitHub issues (title + body) **inside the report** for each real bug. Implement `--file-issues` as an **opt-in** flag that would open issues later. **Do not run it. Do not create any issues now.**
- Add `npm run explore` in `e2e/package.json` (and `explore:agent` if you split the flag). One command should start the isolated stack, run the explorer, write the report, and tear the stack down (same as `npm run smoke`). Support `SMOKE_SKIP_BUILD=1` / `SMOKE_KEEP_DB` / `SMOKE_EXTERNAL_DB` if you reuse the smoke starter.
- README section in `e2e/README.md` (how to run, budget, scope, safety, how to read reports, `--file-issues` is opt-in and off by default).
- Short note in root `AGENTS.md` under the E2E section.
- Optional: a **manual** `workflow_dispatch` GitHub Actions workflow for the *scripted* explorer only, if it can run with the existing CI Postgres-service pattern and **no secrets**. Do not run it on every PR (too long / noisy). If the LLM pass cannot run in Actions without secrets, keep that local-only and say so. Do not change branch protection or add required checks.

## Acceptance (run these, report exit codes)

1. `npm run test:scripts` still passes (database guard, plus any new unit tests).
2. One **real** `npm run explore` (or `SMOKE_SKIP_BUILD=1 npm run explore` if you just built) completes within budget against the isolated stack and writes a report. Zero bugs is OK if coverage of the scoped pages is listed. Paste the report path and a short findings summary in your final message.
3. Confirm the playwright container is removed afterwards and `postgres-db` (dev) is still untouched.
4. Confirm the DB guard still refuses `inventario_db` and port 5432 (existing tests).
5. Existing `lint:ci` and `test:eslint-plugin` pass in backend and frontend. Do not use the dev DB for Jest. You do not need to re-run the full Vitest/Jest unit suites unless you change product code (you should not).
6. No product behaviour changes. Adding `data-testid` is OK only if necessary; prefer existing ones.

## Constraints

- Do not rewrite unrelated code or the Prettier baseline.
- No secrets in committed files. Reports and traces stay gitignored.
- When finished, print: design chosen and why, files changed, how to run, report path, findings (severity + suggested layer), commands + exit codes, whether `--agent` works, whether a manual workflow was added, anything you could not run.

