# Add ESLint rule meperpos/require-string-length-bound

Work only in this worktree: `/home/meper/Projects/MeperPOS-worktrees/lint-string-length-bound` (branch `fix/lint-string-length-bound`, created from fresh `origin/master` at `a69ccfc`, merge of PR #390). Do not touch the main checkout (`/home/meper/Projects/MeperPOS`, branch `feat/multisedes` has uncommitted work), any other worktree, or the dev Postgres `postgres-db` on port 5432 / `inventario_db`. Do not run `npm run db:up` / `db:down`. Do not copy `.env.development` from the main checkout.

## Disk is tight

`df -h /` was ~2.8 GB free (99%). Check `df -h /` first. If free space is under 2.5 GB, stop and report — do not install anything. **Do not npm install / npm ci** in backend or frontend: `node_modules` are already hardlinked from another worktree with an identical package-lock. Do not copy or keep `.next` or `dist`; if a build creates them, delete them when you finish. Never delete files outside this worktree to free space.

## Why

Explorer finding F39: `UpdateOrganizationNameDto` accepted a 1000-character business name because it had `@IsString()` but no `@MaxLength`. That is being fixed in open PR #391 (`fix/business-name-length`), which is **not merged** (it currently conflicts with `master`). To stop the same footgun in other DTOs, add a mechanical layer-02 rule.

Starting clues (confirm or correct them by scanning the code; do not treat this list as complete):

- Likely unbounded `@IsString()` fields today: `UpdateReceiptPrefixDto.prefix`, `UpdateSettingsDto.printHeader` / `printFooter`, and `UpdateOrganizationDto.logoUrl` if it is not already exempt (e.g. via `@IsUrl`).
- `UpdateOrganizationNameDto` on this `origin/master` still has no `@MaxLength`. PR #391 will add `@MaxLength(100)`. In this PR, add `@MaxLength(100)` on that field only if the new rule would fail without it. Mention the overlap with #391 in your summary (a small conflict on that DTO / `docs/bug-rule-log.md` is expected).
- Check Prisma column types, receipt usage (`backend/src/receipts/receipt-data.ts` and related), and existing admin DTO limits when choosing bounds. **No Prisma migrations.**

## Your job (narrow)

1. **Add the rule** `meperpos/require-string-length-bound` to `backend/eslint-plugin-meperpos`, following the pattern of `backend/eslint-plugin-meperpos/rules/require-organization-guard.mjs` and `backend/eslint-plugin-meperpos/tests/require-organization-guard.test.mjs` (`RuleTester` + `node:test`). Register it in `backend/eslint-plugin-meperpos/index.mjs`. Enable it as `'error'` in `backend/eslint.config.mjs` next to `meperpos/require-organization-guard` (that config is what `npm run lint:ci` uses). Do not baseline this rule.

   Behavior: in backend `**/*.dto.ts`, a class property decorated with `@IsString()` must also have `@MaxLength` or `@Length`. Exempt the property when it also has one of: `@IsEnum`, `@IsIn`, `@IsUUID`, `@IsEmail`, `@IsUrl`, `@IsISO8601`, `@IsDateString`, `@Matches`, `@IsValidPassword`, `@IsNumberString`. Confirm this exemption list against the actual codebase (add or drop an exemption only if you find a concrete reason, and say so). Scope the rule to DTO files (filename check in the rule and/or a `files` glob in the eslint config). `@IsOptional()` does not exempt. Decide and document how you treat `@IsString({ each: true })` on arrays (prefer still requiring `@MaxLength` / `@Length`, typically with `each: true`).

2. **Fix existing violations** with sensible bounds justified by a column type, receipt width, or an already-agreed sibling DTO limit. Add or extend backend DTO/unit tests so each newly bounded field rejects a value over the limit and accepts a valid value (including the exact max length). Do not change frontend unless a form would now be inconsistent with the new API limit; if you do, say why.

3. **Rule unit tests** with RuleTester: valid cases (has `@MaxLength` or `@Length`; each exemption decorator; a non-`*.dto.ts` file is out of scope; `@IsNumber()` etc. are out of scope) and invalid cases (`@IsString()` alone, `@IsOptional()` + `@IsString()` with no bound).

4. Append **one new row at the bottom of the table** in `docs/bug-rule-log.md` (do not edit earlier rows). Date `2026-11-22`. Layer **02**. Leave the PR column as `TBD`. Point at the new rule, its tests, and the DTO files you bounded. Briefly mention the rule in the existing "Bug → rule loop (trust stack)" section of `AGENTS.md` (a short sentence or bullet; do not rewrite the section).

5. **Acceptance (paste real commands and exit codes):**
   - `cd backend && npm run test:eslint-plugin` passes, including the new tests.
   - Temporarily remove a `@MaxLength` from a real DTO in this worktree, run `npm run lint:ci`, show that it **fails** on the new rule, then restore the decorator. This is required evidence.
   - `cd backend && npm run lint:ci` is green on the final tree.
   - Backend tests for the newly bounded DTOs are green. Prefer targeted Jest specs (`npx jest <dto>.spec.ts`). Do **not** run the full backend suite if it needs Postgres on 5432. Do not start Postgres. If `npm test` needs `.env.development`, do not copy the main checkout env.
   - If practical, `cd frontend && npm run lint:ci` (no product frontend change is expected).

6. Commit on this branch with a focused message (e.g. `test(lint): require @MaxLength or @Length on DTO @IsString fields`). You may push `fix/lint-string-length-bound` to origin (normal push, no force, no `--force-with-lease` unless the remote is only your own just-pushed commit). **Do not open the PR, do not merge, no auto-merge, no GitHub issues.** I will open the PR with `semaforo:amarillo` and `trust:02-lint-test`.

## When finished, print

1. Rule behavior, the final exemption list, and how DTO-file scoping works.
2. Every field you bounded, the limit you chose, and why.
3. Whether you had to add `@MaxLength(100)` on `UpdateOrganizationNameDto` (overlap with #391).
4. Acceptance evidence: rule tests, the temporary-removal lint:ci failure, final lint:ci, DTO tests (commands + exit codes).
5. Commit SHA, whether you pushed, `df -h /` at the end. Anything you skipped.
