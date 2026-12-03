# Automatic semáforo labeling on every PR (no dumb blockers)

Work only in this worktree: `/home/meper/Projects/MeperPOS-worktrees/semaforo-auto` (branch `chore/semaforo-auto`, from fresh `origin/master` at `c0ab22c`, merge of PR #393). `backend/node_modules` and `frontend/node_modules` are already hardlinked; **do not npm install / npm ci**, and add no npm dependencies anywhere. Do not touch the main checkout (`/home/meper/Projects/MeperPOS`, branch `feat/multisedes`), any other worktree, or the dev Postgres on port 5432. Do not run `npm run db:up`/`db:down`. Disk: ~26 GB free now; still check `df -h /` before heavy steps and delete any `.next`/`dist` you create.

**Parallel work warning:** another task is converting `docs/bug-rule-log.md` into one file per entry. Do NOT edit `docs/bug-rule-log.md`, any bug-log folder, or `.github/pull_request_template.md`. In `AGENTS.md` add only ONE short bullet (see below), placed so it is unlikely to conflict with edits to the existing "Every `fix:` PR ... appends one row to docs/bug-rule-log.md" bullet (for example as the last bullet of the "Bug → rule loop (trust stack)" section, after "Agents never merge").

## Plan first, think hard

The owner explicitly asked: think this through carefully so it introduces **no dumb blockers**. Before writing code, write a short plan (in your output) covering: trigger choice and its security, permission scope, how manual overrides are detected, idempotency on re-runs, failure modes (API error, fork PR with read-only token, label missing, >3000 files) and how each degrades to "no change + warning", and how the tests run inside an existing required job without adding a new required check. Then implement.

## Why

PRs in meperdev/MeperPOS get a semáforo label (`semaforo:verde` / `semaforo:amarillo` / `semaforo:rojo`) that today only the AI admin (Kiroi) applies. PRs the owner opens by hand get none (e.g. #385, #386). We want GitHub to apply it automatically on every PR.

Current criteria (source of truth; read them yourself and encode exactly these, do not invent stricter ones):
- `.github/pull_request_template.md`, section "Semáforo (suggested)": Verde = ready for a human to merge; Amarillo = wants an AI review first; **Rojo = needs human review, required for new lint rules, architecture, auth, payments, inventory, or payroll.**
- Repo label descriptions (already exist): verde "Listo para que un humano mergee. Nunca auto-merge."; amarillo "Quiere revision de IA antes de la revision humana."; rojo "Requiere revision humana (reglas nuevas, arquitectura, auth, pagos, inventario, nomina)."
- `AGENTS.md` "Bug → rule loop (trust stack)".
- History for calibration: #387 trust-stack/CI/eslint plugins = rojo; #388 Playwright tests only (+1310) = amarillo; #389 exploratory test runner (+3127, e2e/ only) = amarillo; #390 product stock DTO + inventory form = rojo; #391 settings organization name DTO = rojo; #392 auth csrf cookie = rojo; #393 new eslint rule + many DTOs = rojo.

Map those criteria to concrete paths by inspecting the repo (backend/src module folders, backend/prisma, eslint plugins/configs, .github/workflows, frontend app routes for inventory/payroll/sales/payments/auth, etc.). Also decide (and document) how to treat: Prisma schema/migrations (architecture → rojo), `.github/workflows/**` and CI config (rojo), new/changed `eslint-plugin-meperpos/rules/**` or eslint configs/baselines (rojo: "new lint rules"), dependency changes (`package.json`/lockfiles: pick a sensible level and justify), docs-only / tests-only small PRs (verde), everything else (amarillo), and size: large PRs should never be verde (choose and document thresholds; check they reproduce #388/#389 as amarillo).

## Design requirements

1. **One config file** with all rules (paths/globs → color + human-readable reason, size thresholds), e.g. `.github/semaforo/config.json` (or `.mjs`). Highest color wins (rojo > amarillo > verde).
2. **Pure classifier** in plain Node ESM, no dependencies (implement the small glob matching you need yourself or use `path.matchesGlob` only if available on Node 22 without flags; be careful), e.g. `.github/semaforo/classify.mjs`. Input: list of files from the GitHub API (`filename`, `previous_filename`, `status` incl. `renamed`/`removed`, `additions`, `deletions`) plus PR totals; output: `{ color, reasons[] }`. Renames must be evaluated on BOTH old and new paths. Deletions count (deleting an auth file is still rojo). Empty file list → no label (or amarillo; justify) and never crash. If the API file list may be truncated (GitHub caps at 3000 files; `changed_files` > files fetched) → do not go verde.
3. **Workflow** `.github/workflows/semaforo.yml`:
   - It must ONLY label, plus create/update ONE summary comment identified by a hidden marker (e.g. `<!-- semaforo-bot -->`) listing color, reasons, and a non-binding suggested `trust:` label if any. Never post duplicates; edit the existing comment.
   - It must NEVER produce a red X on the PR because of classification or API problems: wrap logic so any error logs a `::warning::` and exits 0 (and/or `continue-on-error`). It is not and must not become a required check (do not touch branch protection; mention it in the plan).
   - Trigger: decide between `pull_request` and `pull_request_target` and justify. Constraints: must work for PRs opened by hand from same-repo branches (the normal case here); forks are rare and may degrade to "no label + warning". If you use `pull_request_target`, NEVER checkout or execute PR head code: check out the base ref only (sparse to `.github/semaforo`) and classify from the API file list. If you use `pull_request`, explain why it is safe (same-repo authors already have write; fork tokens are read-only) and that it lets the workflow run on its own PR. Events: opened, synchronize, reopened, ready_for_review (and decide on labeled/unlabeled; avoid loops with its own label writes).
   - `permissions:` minimal at workflow level: `contents: read`, `pull-requests: write` (add `issues: write` only if labels/comments truly require it; verify against GitHub docs and justify).
   - `concurrency` per PR number with cancel-in-progress to avoid label races.
   - Use only `actions/checkout` (pinned major) and Node from the runner (or `actions/setup-node`), calling the REST API with `fetch` and `GITHUB_TOKEN`. Paginate the files endpoint (100/page).
   - **Manual overrides, idempotency:** if the PR has a `semaforo:manual` label → do nothing to labels (comment may say "manual override"). If a human (or Kiroi when creating the PR with `--label`) set a semaforo label that the bot did not set, do not overwrite it on re-runs. Design a robust way to know what the bot last applied (e.g. a hidden marker in the bot comment storing the last bot color) and document it. When the bot's own previous color is present and the new color differs, REPLACE it (remove old `semaforo:*`, add new); never leave two semaforo labels set by the bot. Re-running with no change makes no API writes besides possibly the comment (prefer: no write if unchanged).
   - Do not auto-create labels; if a label is missing, warn and continue. Do not auto-apply `trust:*` labels (they describe the layer a fix was raised to and cannot be derived reliably from paths); only suggest one in the comment.
4. **Unit tests** with `node:test` (no deps), e.g. `.github/semaforo/classify.test.mjs`, covering: each color; highest-wins mix; rename into/out of a rojo path; deletion of a rojo file; huge PR never verde; truncated file list; empty diff; docs-only small verde; tests-only small verde; workflow/prisma/eslint-rule rojo; and the override/replace decision logic (factor that decision into a pure function too: given current labels + bot's last color + computed color → labels to add/remove). Run them inside an EXISTING required job without creating a new check, e.g. add one step to the `lint` job in `.github/workflows/ci.yml` guarded by `if: matrix.package == 'backend'` running `node --test .github/semaforo/` from the repo root. Keep the ci.yml edit to that single step.
5. **Real-PR demo:** add a small script (e.g. `.github/semaforo/demo.mjs` or a test fixture) or just run, using `gh api repos/meperdev/MeperPOS/pulls/<n>/files --paginate` for PRs #385 #386 #387 #388 #389 #390 #391 #392 #393, the classifier on each, and print a table: PR, computed color, reasons (short), actual label. Do not commit fetched JSON unless small and useful as fixtures. Any mismatch: explain it; adjust rules only if the template criteria support it (do not overfit).
6. `AGENTS.md`: one short bullet describing the automation: `.github/workflows/semaforo.yml` labels every PR from `.github/semaforo/config.json`, never blocks, `semaforo:manual` or a hand-set label wins, and when a bug in it is found the fix becomes a rule in the config plus a test (bug → rule).

## Acceptance (paste real commands and exit codes)

- `node --test .github/semaforo/` green from repo root.
- Workflow YAML valid: run actionlint if you can without installing system packages (e.g. `go run github.com/rhysd/actionlint/cmd/actionlint@latest` from /tmp, or download the release binary into /tmp). If impossible, at least parse it with a YAML parser available in node_modules and say so.
- `cd backend && npm run lint:ci` and `npm run test:eslint-plugin` green; `cd frontend && npm run lint:ci` green (nothing there should change).
- Simulate the workflow script locally against a real PR WITHOUT writing: provide a dry-run mode (e.g. `SEMAFORO_DRY_RUN=1`) and run it against PR #393 and #385 using `GITHUB_TOKEN=$(gh auth token)`, showing the labels/comment it would write. Never write labels or comments to any real PR during local testing.
- The demo table for #385-#393.

## Finish

Commit on `chore/semaforo-auto` with a focused message (e.g. `ci: label every PR with the semáforo automatically`). You may push the branch to origin (normal push, no force). **Do not open the PR, do not merge, no auto-merge, no GitHub issues, no label creation, no branch-protection changes.**

Print at the end:
1. The plan/decisions (trigger + why, permissions, override mechanism, failure modes).
2. The encoded rules (path → color → reason, thresholds).
3. Demo table #385-#393 with actual labels, and mismatches explained.
4. Acceptance evidence (commands + exit codes), dry-run outputs.
5. Commit SHA, pushed or not, `df -h /` at the end, anything skipped.
