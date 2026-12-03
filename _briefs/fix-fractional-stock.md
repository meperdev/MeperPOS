# MeperPOS — fix F28: API accepts fractional stock (e.g. 2.5) on product create

You are a coding agent working ONLY in this git worktree:

`/home/meper/Projects/MeperPOS-worktrees/fix-fractional-stock`

Branch: `fix/fractional-stock`, created from up-to-date `origin/master` (`a52b23f`, merge of PR #388).

The administrator (Kiroi) will verify, commit, push, and open the PR. You must NOT commit, push, merge, enable auto-merge, or change branch protection. You must NOT touch any other worktree or the main checkout at `/home/meper/Projects/MeperPOS` (branch `feat/multisedes` has uncommitted work). Do not touch the developer's Postgres (`postgres-db` on port 5432, database `inventario_db`). Do not run `npm run db:up` / `db:down`. Do not copy `.env.development` from the main checkout (it points at that DB).

Leave all changes uncommitted when you finish.

## Disk is tight

`df -h /` was ~4.8G free. `node_modules` for `backend/` and `frontend/` were already hardlink-copied from another worktree with an identical lockfile. Do **not** run `npm install` / `npm ci` unless a package is truly missing. If you must install, run `df -h /` first; if free space is under 3 GB, stop and say so. Never delete files outside this worktree to free space.

## Finding (explorer F28)

The API accepted a fractional stock value (e.g. `2.5`) when creating a product. That must not happen if the domain is integer units.

## Step 1 — confirm the domain (do this first, then implement)

Check whether any product type legitimately needs decimal quantities (weight / units of measure in the Prisma schema or business modules).

Starting clues (confirm or correct them yourself by reading the code):

- `Product.stock`, `reservedStock`, and `minStock` are already `Int` in `backend/prisma/schema.prisma`.
- `InventoryMovement.quantity` / `previousStock` / `newStock` are `Int`. There is no unit-of-measure field. `ProductType` is only `PRODUCT` | `SERVICE`, plus `tracksStock`.
- Import already uses `@IsInt()` for stock (`backend/src/imports/dto/import.dto.ts`).
- The hole is in `backend/src/products/dto/product.dto.ts`: `CreateProductDto.stock` / `minStock` and `UpdateProductDto.stock` / `minStock` use `@IsNumber()` + `@Min(0)`, which allows `2.5`.
- There is no dedicated adjust-stock endpoint; stock writes go through `POST /` and `PUT /:id` (`products.controller.ts`).
- The inventory form (`frontend/src/app/inventory/page.tsx`) uses `<Input type="number">` for Stock / Stock mín. with no `step={1}` and only checks `Number.isFinite` and `>= 0` before submit. There is no Zod schema for this form today (validation is inline). Do **not** add Zod just to have Zod; tighten the existing validation and cover it with Vitest.
- Prices (`costPrice`, `salePrice`, `taxRate`, `promotionValue`) stay decimal. Do not change those.
- Out of scope: sale item quantities, loan quantities, purchase-order quantities — unless you find they are the same product-stock write path. Mention them in the summary if they have the same footgun, but do not expand this PR.

Decision:

- If stock must be an integer everywhere: enforce integer stock on **create and update** (layer 01), including `minStock`.
- If some products legitimately use decimals: enforce integer only where the unit requires it, and explain the decision clearly in your summary. Do not invent a unit-of-measure system in this PR.

## Implementation (layer 01 + regression tests)

If the domain is integer units:

1. Backend DTO: change `stock` and `minStock` on `CreateProductDto` and `UpdateProductDto` from `@IsNumber()` to `@IsInt()` (keep `@Min(0)`). Match the import DTO style. Do not silently truncate `2.5` to `2`.
2. Frontend form: reject non-integers (e.g. `Number.isInteger`) on Stock and Stock mín. for tracked products; set `step={1}` (and `min={0}`) on those inputs. Keep the existing toast path if one already exists for invalid quantities (`Revisa los precios y las cantidades antes de guardar` appears in tests). Integer `0` must still be valid.
3. Regression tests:
   - Extend `backend/src/products/dto/product.dto.spec.ts`: `CreateProductDto` and `UpdateProductDto` reject `stock: 2.5` and `minStock: 2.5` (expect `isInt`); accept integers including `0`. If you can add a lightweight HTTP/controller assertion that create/update returns 400 for `2.5` without a real database, do it. Do not start Postgres.
   - Vitest: the product form must not submit `stock: 2.5` / `minStock: 2.5`. Prefer extending `frontend/src/app/inventory/page.product-form.test.tsx` (or a small sibling test). Existing product-form tests must still pass.
4. Append **one** new row at the bottom of the table in `docs/bug-rule-log.md` (do not edit earlier rows). Date `2026-11-21`. Layer **01**. Issue text can say explorer F28 / fractional stock. Leave the PR column as `TBD` (the administrator will fill the number). Point at the DTO + form validation + test paths.

Do not change Prisma types (they are already `Int`). Do not rewrite unrelated validation. Do not add ESLint rules or AGENTS.md prose unless a mechanical check is impossible — it is not.

## Acceptance (run what you can; paste real exit codes)

`node_modules` are already present. Do not install.

1. Show that the new DTO test **fails** on the pre-fix code (you may temporarily run the new test against the old DTO, or add the test first, run it, then apply the DTO fix). Then show it **passes** after the fix.
2. Same idea for the frontend form test if practical.
3. Backend: `npm run lint:ci` and the new/updated DTO spec (`npx jest src/products/dto/product.dto.spec.ts` or equivalent). If `npm test` needs `.env.development`, do **not** copy the main checkout env. Either run Jest directly on the unit specs, or write a throwaway env in this worktree that does **not** point at port 5432 or `inventario_db`. Skip DB-dependent e2e/integration.
4. Frontend: `npm run lint:ci`, `npx tsc --noEmit`, and `npm test` (or at least the inventory product-form tests if the full suite is too heavy — prefer the full Vitest run).
5. If a command cannot run, say so and why. Never claim a test passed without running it.

## Constraints

- TypeScript / existing style. Node 22 in CI.
- Do not put secrets in files. Do not rewrite unrelated code.
- When finished, print a concise summary: domain decision (with schema citations), files changed, commands run with exit codes, anything you could not run, and leftover risk (e.g. other quantity DTOs still on `@IsNumber()`).
