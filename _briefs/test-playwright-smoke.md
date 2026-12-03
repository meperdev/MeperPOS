# MeperPOS Phase 2 — Playwright smoke E2E (test/playwright-smoke)

You are a coding agent working ONLY in this git worktree:

`/home/meper/Projects/MeperPOS-worktrees/test-playwright-smoke`

Branch: `test/playwright-smoke`, created from up-to-date `origin/master` (274287e, merge of PR #387).

The administrator (Kiroi) will verify, commit, push, and open a PR. You must NOT commit, push, merge, enable auto-merge, or change branch protection. You must NOT touch any other worktree or the main checkout at `/home/meper/Projects/MeperPOS` (branch `feat/multisedes` has uncommitted work).

Leave all changes uncommitted when you finish.

## Hard safety rule: never touch the developer's database

The existing `backend/docker-compose.yml` is the **dev** database:

- container `postgres-db`
- port `127.0.0.1:5432`
- database `inventario_db`
- volume `postgres_data`

**Do not** start, stop, migrate, seed, drop, or connect to that instance. Do not run `npm run db:up` / `db:down`. Do not use `DATABASE_URL` that points at `localhost:5432` or `inventario_db`.

Create a **dedicated** Playwright Postgres, for example:

- compose file such as `backend/docker-compose.playwright.yml` (or `e2e/docker-compose.yml`)
- unique container name, e.g. `meperpos-playwright-postgres`
- unique host port, e.g. `127.0.0.1:55433:5432`
- unique database name, e.g. `meperpos_playwright`
- unique volume (or tmpfs). Never bind-mount or reuse `postgres_data`.

CI should use a GitHub Actions `postgres` **service** (same pattern as the existing backend job) with its own `DATABASE_URL`, not the dev compose file.

If you cannot create an isolated DB without risking the dev data, stop and say so clearly. Do not proceed.

Also avoid colliding with a possible local dev server: if 3000/3001 may already be in use, bind the smoke backend/frontend to dedicated ports (e.g. backend 3101, frontend 3100) via env.

## Goal

Add a Playwright E2E **smoke** suite for 3–5 critical flows of the real MeperPOS UI, deterministic, against a locally started backend + frontend + the isolated seeded test DB.

Suggested flows (pick 3–5 that actually work in this codebase; adapt if a flow is unfinished):

1. **Login** — fill `#email` / `#password` on `/login` (`data-testid="login-form-emblem"` exists) and land in the app (dashboard or POS).
2. **Create a sale / checkout** — on `/pos` (`data-testid="pos-page-root"`, `pos-cart-total`) add a seeded product and complete a cash checkout.
3. **Inventory: create a product** — `/inventory`, "Nuevo producto", submit a unique name/SKU, assert it appears.
4. Optional: open `/sales` and see the sale just created, or a cash-close / end-of-day flow if it is a first-class UI.

Prefer existing `data-testid`s. You may add `data-testid` attributes where needed; that is test infrastructure, not a product behavior change. Do **not** change business logic, pricing, auth, or schema unless you discover a real blocking bug. If you must change product code, document it clearly (the PR will be labeled rojo).

Style reference (optional): `/home/meper/Projects/landing-generator` uses Playwright for QA (artifacts, Chromium, scripts). For MeperPOS, a standard `playwright.config.ts` + `@playwright/test` is preferred over ad-hoc scripts.

## Implementation expectations

- Put the suite in a clear place (`e2e/` at repo root, or `frontend/e2e/`). Add `@playwright/test` where it belongs; update lockfiles only if required.
- Config: baseURL, screenshot/trace/video on failure, reasonable timeouts. Use `PLAYWRIGHT_BROWSERS_PATH` or `npx playwright install chromium` in CI (CI image may already have Chrome; prefer a documented, reproducible install).
- npm scripts, e.g. `test:e2e:smoke` and a one-command orchestrator that:
  1. starts the isolated Postgres (or uses the CI service)
  2. waits until it accepts connections
  3. `prisma migrate deploy` + a deterministic seed against **only** that DB
  4. starts backend + frontend on the smoke ports
  5. waits for health
  6. runs Playwright
  7. shuts down the app processes and the **playwright** Postgres (never the dev one)

- Seed: deterministic credentials and catalog documented in `e2e` docs / env example. Reuse the existing seed only if you can point it at the isolated DB via `DATABASE_URL` and `NODE_ENV=development` or `test`. Do not print or invent production secrets. Org demo users from `seed.ts` (`admin@cafeteria-demo.com` / `admin123`) are already in-repo; you may use a dedicated e2e user instead. SuperAdmin requires `SUPER_ADMIN_PASSWORD` — prefer an org admin for the smoke login so you do not need that env.

- CI: add a job to `.github/workflows/ci.yml` (do not create a second workflow unless clearly better). It must:
  - run on pull_request (and push to master if the other jobs do)
  - use a Postgres service with a dedicated `meperpos_playwright` (or similar) database
  - install deps, generate Prisma client, migrate + seed the service DB, build or start frontend+backend, run the smoke suite
  - upload Playwright traces/screenshots/videos as artifacts **on failure** (and optionally always)
  - **Do not** change branch protection. Do not add this job to required checks.

- Docs:
  - How to run locally (isolated ports + isolated DB), how to add a new flow, how to look at traces.
  - Short update to root `AGENTS.md`: smoke tests must pass; how to add a flow; reminder of the isolated DB rule.
  - Append a row to `docs/bug-rule-log.md` **only if** you find and raise a real bug up the stack. Otherwise leave the log alone.

## Acceptance (run what you can, report exit codes)

1. The smoke suite passes **twice in a row** locally against the isolated stack (no flakes).
2. A deliberately broken assertion (temporary, revert it) makes the suite fail, proving the tests can fail.
3. Existing `npm run lint:ci` and `test:eslint-plugin` still pass in backend and frontend. Frontend `npx tsc --noEmit` and `npm test` still pass. Backend `npm run build` and Jest unit tests still pass (exclude `.int.spec`, e2e HTTP, and `reports.golden.spec` if you have no right to use a DB; do **not** use the dev DB for those).
4. Describe exactly how CI will run the job so the administrator can confirm it on the PR.

If Playwright browsers are missing, install Chromium locally in a user-level cache (not into the dev DB, not into the main checkout).

## Constraints

- TypeScript, existing repo style, Node 22 is what CI uses.
- No secrets in committed files. Provide `.env` examples for the smoke stack only.
- Do not rewrite unrelated code. Do not reformat the 71-file Prettier baseline.
- When finished, print a concise summary: files changed, flows covered, how the isolated DB is wired (ports, container, compose file), commands you ran with exit codes, any product-code changes, any bug found, anything you could not run.

