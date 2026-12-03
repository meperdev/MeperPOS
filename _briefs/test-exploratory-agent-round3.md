# MeperPOS Fase 3 — follow-up (round 3, last): harden the report write and re-run explore

The implementation from round 2 is in this worktree and is mostly done. The first real `npm run explore` ran every scripted scenario (login, coverage, inventory, pos, sales, settings, reports, edge-paths, dashboard) against the isolated stack (Postgres 55433, apps 3100/3101) and then died with `ENOSPC: no space left on device` while writing `REPORT.md` (`writeFileSync` in `e2e/scripts/run-explore.mjs`). Traces for the last scenarios also failed. `REPORT.md` is 0 bytes; findings were only in memory and were lost. The runner then could not `docker compose down` the Playwright DB because the disk was at 100% (7.9 MiB free on a 186G btrfs volume).

Kiroi already freed ~5 GiB (npm cache + `node_modules`/`.next` from the already-merged Phase 1 and Phase 2 worktrees only) and successfully ran `docker compose -p meperpos-playwright down --volumes`. `postgres-db` on port 5432 was not touched and must stay that way. There is now ~5 GiB free. Do not delete anything else on the machine to “clean up.”

## Your job

1. **Harden the runner** (small, focused edits only):
   - A finished bash must still write `REPORT.md`, `findings.json`, and `run.json` even if saving a Playwright trace or screenshot fails.
   - Do not exit 1 just because a trace could not be saved. Exit 1 only when the stack/runner itself fails or sign-in fails (same as today).
   - Write the report in a `finally` (or write a partial report if `explore()` throws after scenarios have run).
   - Keep per-scenario traces if you want, but catch ENOSPC/trace errors and keep going. If free space on the report volume is under ~1 GiB at the start, skip traces and say so in the report (screenshots + findings are enough).
   - Do not rewrite the scenarios, stack helper, or docs unless a sentence is needed about traces being best-effort.

2. **Re-run the first official explore** (required):
   - `cd e2e && npm run explore` (no `--file-issues`, no `--agent`). Let it finish within the 15 min / 60 action budget.
   - Confirm it uses 127.0.0.1:55433, tears the Playwright DB down at the end, and never talks to port 5432 / `inventario_db`.
   - Confirm `e2e/exploratory/reports/<run>/REPORT.md` is a real report (coverage of pages visited even if zero bugs; each finding has severity, suggested layer, repro steps, evidence). Draft issues stay in the report; do not file them.

3. **Tests and lint** (required):
   - `cd e2e && node --test "exploratory/**/*.test.mjs" "scripts/**/*.test.mjs"` (all pass; guard still rejects the dev DB).
   - `cd backend && npm run lint:ci`
   - `cd frontend && npm run lint:ci`
   - Plugin tests if they are a quick npm script.

4. Hard rules, unchanged: this worktree only; no commit/push/merge; no GitHub issues; no branch protection changes; never touch the dev Postgres or other worktrees or the main `feat/multisedes` checkout.

## When finished, print

Design (scripted explorer vs `--agent`), how to run it, the **new** report path, every finding (severity + suggested layer) plus coverage, commands with exit codes, and anything skipped.
