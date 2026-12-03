# MeperPOS Phase 1 — Trust Stack (chore/trust-stack-phase1)

You are a coding agent working in this git worktree only:

`/home/meper/Projects/MeperPOS-worktrees/chore-trust-stack-phase1`

Branch: `chore/trust-stack-phase1` (created from up-to-date `origin/master`, commit ca23465 or later).

The administrator (Kiroi) will verify your work, commit, push, and open a PR. You must NOT commit, push, merge, enable auto-merge, or change branch protection. You must NOT touch any other worktree, the main checkout at `/home/meper/Projects/MeperPOS` (branch `feat/multisedes` has uncommitted work), or any other branch.

Do all implementation in this worktree. Leave the changes uncommitted.

## Context (Trust Stack / inverted pyramid)

Every bug fix should be pushed as high as possible:

1. Codebase — architecture, types, boundaries (Prisma, Zod, class-validator, Nest module limits)
2. Static analysis — lint, tests, CI
3. Prose — AGENTS.md / skills, only if it cannot be checked mechanically
4. Human review last

Agents never merge. A PR is opened; a human merges.

This Phase 1 work is the foundation so that future `fix:` PRs can automatically produce a lint rule or regression test.

## Deliverables

### 1. `lint:ci` scripts + blocking CI lint job

- Add `lint:ci` in `backend/package.json` and `frontend/package.json` that runs ESLint **without** `--fix`.
- Do not break the existing `lint` scripts unless you must; the backend `lint` script currently includes `--fix` — leave that as a local convenience if you keep it, but CI must use `lint:ci` without `--fix`.
- Add a **blocking** lint job (or blocking steps in the existing jobs) in `.github/workflows/ci.yml` for both backend and frontend. Lint failures must fail the pipeline.
- Also run the new plugin RuleTester tests in CI (see below).
- Existing lint errors: fix only trivially safe ones (unused imports, obvious formatting that does not change behavior). If errors are numerous, scope a baseline so CI is green (for example keep pre-existing stock rules at warn, while new plugin rules are error). Document the choice clearly in the PR-facing doc (`docs/bug-rule-log.md` and/or a short note in the lint config or a comment in ci.yml). Do not hide new plugin rules behind warn.

### 2. Local ESLint 9 plugins

Create:

- `backend/eslint-plugin-meperpos/`
- `frontend/eslint-plugin-meperpos/`

Wire each into the existing ESLint 9 flat configs:

- `backend/eslint.config.mjs`
- `frontend/eslint.config.mjs`

Each plugin must include **one meaningful example rule derived from a real pattern already present in this repository**, not a toy `no-console` unless that is genuinely a project convention.

Good sources (pick real ones you can justify by citing a file):

- Frontend `AGENTS.md` / root `AGENTS.md` conventions (e.g. `cn()` for Tailwind class merging, `formatCurrency` for COP, `getApiErrorMessage` for Axios errors).
- Backend DTO / `class-validator` / tenant-scoping / ValidationPipe patterns.
- Other repeated footguns you find in the code.

Each rule needs:

- A clear rule id and documentation comment (what it forbids, why, how to fix).
- RuleTester tests (or equivalent automated tests) with at least one invalid fixture (the broken pattern must fail) and one valid fixture (the fixed pattern must pass).
- Those tests must be runnable via an npm script (e.g. `test:eslint-plugin` in each package) and that script must run in CI.

Package the plugins so they can be imported locally (file: or relative import) without publishing to npm.

### 3. Pull request template

Create `.github/pull_request_template.md` with a trust-stack checklist:

- Which layer the fix was raised to: 01 types/boundaries, 02 lint/test, 03 AGENTS.md prose
- Acceptance evidence (command + result, or CI link)
- Semáforo suggestion: verde (ready for the human to merge — never auto-merge), amarillo (AI review), rojo (human review; use rojo for new lint rules, architecture, auth/payments/inventory/payroll)
- Reminder: agents never merge

### 4. Append-only bug → rule log

Create `docs/bug-rule-log.md` as an append-only log with a table or consistent entries:

- date
- issue/PR (this first entry can say "this Phase 1 PR / pending")
- bug or footgun addressed
- layer (01/02/03)
- rule or test path
- PR

Seed it with the two example rules (backend + frontend) as the first entries.

### 5. Short section in root `AGENTS.md`

Add a short section (do not rewrite the whole file) describing:

- The bug → rule loop (prefer 01 types/boundaries, then 02 lint/test, then 03 AGENTS.md).
- Every `fix:` should raise the fix up the stack and add a log entry in `docs/bug-rule-log.md`.
- Agents never merge; they leave a PR for a human.

## Acceptance test (you should run what you can)

Run these in this worktree and leave the output in your summary. If Postgres is not available, skip DB-dependent e2e/integration suites and say so clearly. Prefer unit tests that do not need a database.

Required:

1. Broken fixture fails each new rule; fixed fixture passes (plugin tests).
2. `npm run lint:ci` passes in `backend/` and in `frontend/`.
3. Plugin tests pass in both packages.
4. Existing backend **build** and **Jest unit** tests still pass. Skip DB-dependent e2e if no Postgres.
5. Existing frontend `npx tsc --noEmit` and `npm run test` (Vitest) still pass.

Suggested commands (adjust if package scripts differ, but keep the same meaning):

```bash
cd backend && npm run lint:ci
cd backend && npm run test:eslint-plugin   # or whatever you named it
cd backend && npm run build
# Jest unit only, if you can select a unit project/config that does not need Postgres:
cd backend && npm test -- --testPathIgnorePatterns=e2e --passWithNoTests
# If the default `npm test` is mixed, prefer the documented unit setup. State what you ran.

cd frontend && npm run lint:ci
cd frontend && npm run test:eslint-plugin
cd frontend && npx tsc --noEmit
cd frontend && npm test
```

Install dependencies in this worktree if `node_modules` is missing (`npm ci` in backend and frontend). Do not modify lockfiles unless a new local dependency entry is truly required (e.g. a `file:` plugin). Prefer implementing the plugins so they are imported by path from the eslint config without forcing a lockfile change, if that is cleaner. If you must change lockfiles, only as a consequence of a legitimate package.json change.

## Constraints

- TypeScript / ESLint 9 flat config already in use. Match existing style.
- Node 22 is what CI uses (`setup-node` in ci.yml), even if the machine has a newer Node.
- Do not add a feature-flag SaaS, Playwright, branch protection, or labels. Just the repo files listed above.
- Do not put secrets in files.
- Do not rewrite unrelated code.
- When finished, print a concise summary: files changed, rule names and the real patterns they encode (with source file citations), lint baseline decisions, commands you ran and their exit codes, anything you could not run.

