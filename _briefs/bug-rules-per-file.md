# Bug → rule log: one file per entry (end the recurring merge conflicts)

Work only in this worktree: `/home/meper/Projects/MeperPOS-worktrees/bug-rules-per-file` (branch `docs/bug-rules-per-file`, from fresh `origin/master` at `c0ab22c`, merge of PR #393). Do not touch the main checkout (`/home/meper/Projects/MeperPOS`, branch `feat/multisedes`), any other worktree, or Postgres on port 5432. Do not run `npm install`/`npm ci`: `backend/node_modules` and `frontend/node_modules` are already in place (hardlinked) and the Prisma client is generated. Do not create or keep `.next`/`dist`.

## Plan carefully first

The owner asked explicitly: think this through so it introduces **no dumb blockers** (no new required checks, no regenerated files that conflict, no CI failure for a missing entry, nothing that needs coordination between parallel PRs). Before editing, write a short plan, then look for ways your plan could block or conflict a future PR and remove them.

## Why

`docs/bug-rule-log.md` has one markdown table and every `fix:` PR appends a row at the bottom. Any two open PRs touching it conflict on the same lines (it broke PRs #391, #392 and #393 in a row). Goal: two parallel PRs that each add an entry must merge cleanly in any order.

## Design requirements

1. **One file per entry** in a new folder, suggested `docs/bug-rules/`. File name: `YYYY-MM-DD-<slug>.md`, where the slug includes the PR number when known (`2026-11-21-pr-392-csrf-cookie-ttl.md`) or a descriptive slug otherwise. Names must be unique without coordination: **no sequential numbering**, no shared counter.
2. **Small YAML frontmatter** per entry. Suggested fields: `date` (required), `layer` (required; `01`, `02`, `03`, or a combination like `01+02` for the CSRF row), `title`/short bug summary, `source` (issue/finding, optional), `pr` (optional, number or null: a fix PR does not know its own number until it is opened, so `pr` must be allowed empty/TBD), `paths` (rule/type/test paths, list, optional). Body: the full bug/footgun description in prose. Pick a format that is readable on GitHub and trivially parseable without new dependencies.
3. **Migrate every existing row faithfully.** There are 6 rows today (#387 x2, #390, #391, #392, #393). Keep the date, issue/PR text, full description, layer, rule/test paths, PR link. Nothing lost or reworded beyond formatting. Show a check that the entry count equals the old row count (6) and that each old row's key content is present.
4. **No hand-edited shared index.** `docs/bug-rule-log.md` stays (many files point to it, including `.github/workflows/ci.yml` comments and eslint configs) but becomes a **static README**: what the log is, the layers, how to add an entry (copy a template, file name convention, frontmatter), that entries are append-only (never edit/delete an old entry; a superseding rule gets a new entry that says so). **No table in it.** Keep the existing "Lint baseline (Phase 1)" section there unchanged (the eslint configs reference it). Consider adding a `docs/bug-rules/_TEMPLATE.md` (or similar, clearly excluded from the entries) to copy.
5. **Optional index printer**: a zero-dependency Node script (e.g. `scripts/bug-log.mjs` at the repo root, or wherever fits best; note there is no root package.json) that reads the folder and prints the table to stdout, sorted by date then file name. Its output is **never committed** and **never checked in CI**. If convenient expose it as an npm script (e.g. `npm run bug-log` in `backend/`), but do not create a root package.json just for this unless you are sure it cannot affect CI or installs.
6. **Validation is optional; if you add it, it must be lenient.** It may only run inside an **existing** CI step without editing `.github/workflows/` (e.g. a `node:test` file picked up by an existing script such as backend `test:eslint-plugin`, extending that npm script's glob if needed). It should check only that each entry file in the folder has parseable frontmatter with `date` and `layer` and a file name matching the convention, with a clear error message saying which file and what to fix. It must NOT fail because a PR lacks an entry, because `pr` is empty, or because optional fields are missing. Unknown extra fields are fine. Include tests for the validator/printer (valid entry, missing date, template file ignored).
7. **Update every reference** to the old append-a-row instruction. Known references (`git grep -n bug-rule-log`): `.github/pull_request_template.md` line 18, `AGENTS.md` line 148, `backend/eslint-plugin-meperpos/index.mjs`, `frontend/eslint-plugin-meperpos/index.mjs`, `backend/eslint-plugin-meperpos/rules/require-string-length-bound.mjs`, eslint configs/baseline, `.github/workflows/ci.yml` comment. Also search for other wording like "append", "one row", "bug-rule", "bug → rule" in the repo (docs, skills, prompts, `.opencode`/`.agents`/`.claude` folders if tracked). Rules:
   - Change only what is now wrong. References that just say "see docs/bug-rule-log.md" for the baseline or the concept are still correct; leave them.
   - **Do not edit `.github/workflows/`** (a parallel PR is adding a labeling workflow there). The ci.yml comment can stay as is.
   - In `AGENTS.md` and the PR template, change the single line only (a parallel PR may edit nearby lines; keep diffs minimal, no reflowing).
8. Commit message prefix `docs:` or `chore:`. This PR itself gets **no** log entry unless you think it belongs (it is process, not a bug fix).

## Acceptance (paste real commands and exit codes)

- Entry count in the folder = 6, with a check that each old row is represented (e.g. old PR links/paths present in the new files).
- `git grep -n -i -E "append.*row|one row|bottom of the table"` shows no stale instruction.
- The index printer prints a 6-row table.
- Validator tests (if added) pass; show that a deliberately broken entry fails with a clear message, then remove it.
- `cd backend && npm run test:eslint-plugin && npm run lint:ci` green; `cd frontend && npm run test:eslint-plugin && npm run lint:ci` green.
- **No-conflict demo (local only, never push these):** in a scratch clone (`git clone` this worktree into `/tmp/bugrules-demo`, delete it afterwards) create two branches off your commit, each adding a different new entry file (same date, different slug), merge both into a third branch in both orders, and show zero conflicts.

## Finish

Commit on `docs/bug-rules-per-file` and push it to origin (plain push, no force). **Do not open the PR, do not merge, no auto-merge, no GitHub issues.** Print: the plan you followed and blockers you avoided; the new structure; how to add an entry; every file changed; acceptance evidence; commit SHA; `df -h /home` at the end.
