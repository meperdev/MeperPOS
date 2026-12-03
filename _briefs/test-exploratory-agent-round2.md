# MeperPOS Fase 3 — follow-up (round 2): finish the exploratory runner

The previous OpenCode session hung for ~12 minutes (no new files or logs) right after announcing it would write the optional `--agent` LLM pass. It had already written the library, scenarios, and stack helper. **Do not rewrite those files unless a bug blocks you.** Finish the remaining work, run the first explore, and stop. Do not commit, push, merge, or file GitHub issues.

## Already done (keep it)

Worktree: `/home/meper/Projects/MeperPOS-worktrees/test-exploratory-agent`
Branch: `test/exploratory-agent` (from origin/master). Main checkout and other worktrees are off limits. Never touch the dev Postgres (`postgres-db`, port 5432, `inventario_db`).

These exist and their unit tests already passed (`cd e2e && node --test "exploratory/**/*.test.mjs"` → 12/12):

- `e2e/scripts/stack.mjs` — shared isolated stack (Postgres 55433, apps 3100/3101). `e2e/scripts/run-smoke.mjs` already uses `createStack({ label: "smoke" })`.
- `e2e/exploratory/lib/budget.mjs`, `findings.mjs`, `report.mjs`, `issues.mjs`, `session.mjs`, `lib.test.mjs`
- `e2e/exploratory/scenarios.mjs` — login, coverage of pages, inventory odd inputs, POS, sales, settings (and likely reports).
- `e2e/exploratory/seed.mjs` — must keep mirroring `e2e/fixtures/seed.ts`.
- `@axe-core/playwright` is already in `e2e/package.json` / lockfile. Playwright 1.65.1 + Chromium are installed.

`ExplorerSession` already records console errors, failed network / 4xx / 5xx, layout issues, and axe. `issues.mjs` already has `--dry-run` and must not call `gh` unless `--file-issues` is set. **Never pass `--file-issues` on this run.** Drafts belong in the report only.

## Still to implement

1. **Runner:** `e2e/scripts/run-explore.mjs` (or `e2e/exploratory/run.mjs`) and `npm run explore` in `e2e/package.json`. It must:
   - Use `createStack` + the existing `database-guard` so the dev DB can never be the target.
   - Start the isolated stack, log in as the e2e owner, run the scripted scenarios with a time/step budget (defaults: something like 15–20 minutes and a few dozen actions; overridable via flags/env).
   - Scope: the 3 smoke flows plus sales list, settings, reports. No destructive ops outside the test DB. Never real payments or emails.
   - Capture screenshots/traces/console/network into a **gitignored** folder `e2e/exploratory/reports/<date-or-run-id>/`.
   - Write `REPORT.md` (and JSON if useful) with coverage of pages visited even if zero bugs; each finding has repro steps, evidence paths, severity, and a suggested trust-stack layer (01 types/boundary, 02 lint/test, 03 AGENTS.md).
   - Include drafted GitHub issue text in the report. `--file-issues` is opt-in and off by default. Do not create issues.
   - Exit 0 after a completed run even if findings exist (this is a bug bash, not a CI gate). Non-zero only on runner/stack failures.
   - Tear down the stack in `finally` (apps + playwright Postgres). Honour `SMOKE_KEEP_DB` / `SMOKE_SKIP_BUILD` / `SMOKE_EXTERNAL_DB` already documented in `stack.mjs` if that is natural.
   - Also add `npm run test:exploratory` (or extend `test:scripts`) so the lib tests run.

2. **Optional `--agent` pass (do not get stuck here):** after (or as a short bounded extension of) the scripted run, optionally drive a few extra steps with an LLM using Santiago's existing CLIs — prefer OpenCode with a one-off config that:
   - uses the already-installed `browse` MCP (`/home/meper/.local/bin/browse mcp`) or `@playwright/mcp` if already available, restricted to the isolated stack origin (localhost 3100/3101);
   - denies edit/shell/subagent (read + browser only);
   - has a hard time/step cap;
   - needs **no new API keys**.
   If wiring a sandboxed OpenCode/MCP agent is flaky or would take more than ~20 minutes of implementation, **ship `--agent` as a clearly documented stub or skip** and say so. The scripted Playwright explorer is the required acceptance path. Do not hang on docs or nested `opencode mcp` probes — if a probe needs a timeout, keep it under 20s.

3. **Docs:** a section in `e2e/README.md` and a short note in `AGENTS.md` explaining `npm run explore`, the isolated DB, the budget, `--file-issues`, and that `--agent` is optional.

4. **gitignore:** `e2e/exploratory/reports/` (and traces/screenshots) must be ignored. Do not commit reports, traces, or `test-results`.

5. **Optional GitHub Actions:** a `workflow_dispatch`-only workflow that runs the *scripted* explore is OK only if it can run with the existing CI Postgres service and **without new secrets**. If it would need secrets, Anthropic/OpenAI keys, or a login you cannot safely seed, **omit the workflow** and document that explore is local-only.

6. **Do not** change product code, branch protection, required checks, or the existing E2E smoke job's required/optional status. Do not touch `feat/multisedes` or the main checkout.

## Acceptance (you must run these)

From the worktree:

- `cd e2e && node --test "exploratory/**/*.test.mjs" "scripts/**/*.test.mjs"` — all pass, and the DB guard still rejects `inventario_db` / port 5432.
- One real `cd e2e && npm run explore` against the isolated stack, completing within the budget, producing `e2e/exploratory/reports/<run>/REPORT.md` (even if zero bugs: list pages visited). Do **not** use `--file-issues`.
- Confirm the playwright Postgres on 55433 is used and then torn down; `postgres-db` on 5432 stays untouched.
- If time allows: `cd backend && npm run lint:ci` and `cd frontend && npm run lint:ci` (and plugin tests if quick). Existing unit tests are already in CI; you do not need to re-run the full Jest/Vitest suites if lint:ci is green, but mention what you skipped.

## When finished, print

- The design you shipped and why (scripted explorer vs `--agent`).
- How to run it (`cd e2e && npm run explore`, useful flags).
- The first-run report path and every finding (severity + suggested layer) plus coverage.
- Commands you ran with exit codes.
- Anything you could not run or chose to stub, and why.
