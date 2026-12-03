# F39 — Limit organization business name length (layer 01)

You are a coding agent working ONLY in this git worktree:

`/home/meper/Projects/MeperPOS-worktrees/fix-business-name-length`

Branch: `fix/business-name-length`, created from up-to-date `origin/master` (`a52b23f`, merge of PR #388).

The administrator (Kiroi) will verify, commit, push, and open the PR. You must NOT commit, push, merge, enable auto-merge, or change branch protection. You must NOT touch any other worktree or the main checkout at `/home/meper/Projects/MeperPOS` (`feat/multisedes` has uncommitted work). Do not start, stop, migrate, seed, drop, or connect to the dev database (`postgres-db` on `127.0.0.1:5432` / `inventario_db`). Do not run `npm run db:up` / `db:down`.

Leave all changes uncommitted when you finish.

## Disk (hard stop)

The machine is tight (~4.8 GB free, disk at 98%). Before ANY `npm install` / `npm ci`:

1. Run `df -h /`.
2. If available space is under 3 GB, STOP immediately and report. Do not delete other worktrees or caches to make room.
3. Install only what you need, one tree at a time, and re-check `df -h /` between installs.
   - Backend first (`cd backend && npm ci` or `npm install`).
   - Frontend only if still ≥ 3 GB free after backend.
   - Do NOT install `e2e/` or Playwright browsers. This fix does not need them.
4. Do not use the dev DB. Do not fill `/tmp` (tmpfs).

## The bug (explorer F39)

`settings/general` accepts a 1000-character business name. The gap is **not** the admin org DTOs — those already have `@MaxLength(100)`:

- `backend/src/admin/dto/create-organization.dto.ts` — `CreateOrganizationDto.name` already `@MaxLength(100)`
- `backend/src/admin/dto/update-organization.dto.ts` — `UpdateOrganizationDto.name` already `@MaxLength(100)`

The open hole is the settings endpoint the general page actually calls:

- Backend: `UpdateOrganizationNameDto` in `backend/src/settings/dto/settings.dto.ts` — `name` has `@IsString()` + `@IsNotEmpty()` and **no** `@MaxLength`.
- Route: `PATCH /settings/organization` in `backend/src/settings/settings.controller.ts` (`updateOrganizationName`).
- Service (`settings.service.ts` `updateOrganizationName`) already trims and rejects empty names, but does **not** cap length, so a 1000-char name is persisted on `Organization.name`.
- Frontend: `frontend/src/app/settings/(general)/general/page.tsx` — `<Input id="organization-name">` has **no** `maxLength` and no schema. Hook: `useUpdateOrganizationName` in `frontend/src/hooks/useSettings.ts` patches `{ name }`.
- Prisma: `Organization.name` is unbounded `String` (no `@db.VarChar`).

The UI copy says the name "Aparece en la cabecera de los comprobantes." Confirm quickly where it is printed (receipts, invoices, headers) and then pick the max.

## Required max

**Use 100 characters**, unless you find a documented/layout reason to pick something else in the 100–120 range.

Why 100 is the default: it already is the cap on create/update organization in the admin DTOs, so settings must not be a bypass. Thermal receipt headers are typically much narrower (~32–48 chars/line), so 100 is already generous. If you choose a different number, you must also update the admin DTOs to the same cap and explain why.

Export the constant from one shared place if it is trivial (e.g. a small constant used by the DTO and, if useful, documented for the frontend). Do not create a new package or a large shared module just for this.

## Implement at layer 01 (types / boundaries)

1. **DTO (required):** on `UpdateOrganizationNameDto.name` add `@MaxLength(100)` (or the chosen cap). Keep `@IsString()` + `@IsNotEmpty()`. If you add trim via `@Transform`, keep it consistent with existing DTO style; the service already trims, so Transform is optional, not a substitute for `@MaxLength`. `@MaxLength` must apply to the string being validated (if you trim in Transform, validate the trimmed value).
2. **Frontend (required):** add `maxLength={100}` (or the chosen cap) on the organization name `<Input>`. The general page does not use Zod today — add a small Zod schema for this field (do not refactor the whole page onto a form library) and validate on submit so a too-long name cannot be sent. Show a clear validation message. Keep using `getApiErrorMessage` for API errors (do not read `error.response.data.message` by hand).
3. **Prisma `@db.VarChar(100)` (optional, prefer skip if risky):** only if you can prove no existing row exceeds the cap. You must **not** query the dev DB on 5432 to check this. If you cannot prove it safely, **do not** add a migration. DTO + frontend is enough for this PR. Report that you skipped the migration and why.
4. **Sibling free-text fields:** apply the same `@MaxLength` pattern only if it is trivial and clearly the same class of bug on this form/DTO file. Otherwise **list them, do not change them**. Already visible holes in the same file: `UpdateReceiptPrefixDto.prefix`, `UpdateSettingsDto.printHeader`, `UpdateSettingsDto.printFooter` have no `@MaxLength`. `UpdateOrganizationDto.logoUrl` also has none (URL — leave it unless obviously trivial). Do not expand the PR into a repo-wide MaxLength audit.

Do not change business logic, pricing, auth, or unrelated formatting. Do not reformat the Prettier baseline files.

## Tests (fail first, then pass)

Follow this order and record exit codes:

1. Write the new tests **before** (or temporarily without) the production cap, run them, and show they fail for the right reason (1000-char / 101-char name accepted today).
2. Apply the fix.
3. Re-run and show they pass.
4. Then run lint and existing tests (see Acceptance).

Required tests:

- **Jest DTO unit test** next to the DTO, same style as `backend/src/admin/dto/update-electronic-invoicing.dto.spec.ts`: `plainToInstance` + `validate()`. Cover: 100-char name accepted, 101-char (and a 1000-char) name rejected, empty / whitespace-only still rejected, a normal short name accepted. Optionally also a ValidationPipe/HTTP test that the endpoint would return 400 — but **no real database**, no e2e stack, no port 5432. A DTO unit test is sufficient if you cannot do a pipe test cleanly.
- **Vitest for the form** in `frontend/src/app/settings/(general)/general/page.behavior.test.tsx` (extend the existing file): the input has `maxLength=100` (or chosen cap); submitting / typing past the limit does not call the API with an over-long name; a too-long value is blocked in the UI.

Do not add Playwright tests.

## Bug-rule log

Append **one new row at the bottom of the table** in `docs/bug-rule-log.md` (do not edit earlier rows). Layer **01**. Date `2026-11-21`. Leave the PR cell as `(pending)` or blank — the administrator will fill the URL. Describe: settings/general (and `PATCH /settings/organization`) allowed an unbounded business name, bypassing the admin `@MaxLength(100)`, which overflows receipt/invoice headers.

Do not add a new ESLint rule in this PR.

## Lint-rule proposal (write it in your summary, do not implement)

If you confirm a generic pattern (string fields on class-validator DTOs with `@IsString()` and no `@MaxLength` / `@Length` / `@IsEnum` / `@IsEmail` / `@IsUUID` / `@IsUrl` / password validators, etc.), propose an `eslint-plugin-meperpos` rule (name, what it flags, obvious exemptions, where it would live). Do **not** implement it now.

## Acceptance (run what you can, report exit codes)

1. New DTO tests fail before the cap, pass after.
2. New frontend form tests fail before the cap, pass after.
3. `backend`: `npm run lint:ci` and `npm run test:eslint-plugin` pass. Jest unit tests pass. Exclude `.int.spec`, HTTP e2e, and `reports.golden.spec` if they need a DB. `npm run build` if disk and time allow.
4. `frontend` (only if installed): `npm run lint:ci`, `npx tsc --noEmit`, `npm test`, `npm run test:eslint-plugin`.
5. No migration unless proven safe without touching the dev DB.

## When finished

Print a concise summary with:

- Chosen max and why (cite the admin DTO precedent and where the name is printed).
- Files changed (and files you chose not to change).
- Whether a Prisma migration was added, and why or why not.
- Other free-text org/settings fields still missing `@MaxLength`.
- The eslint-plugin-meperpos rule proposal (or why no generic pattern).
- Commands you ran with exit codes, including the fail-then-pass evidence.
- Anything you could not run (disk, missing install, etc.).

Do not commit.
