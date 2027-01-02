# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Full-stack inventory management system (MeperPOS) with a Point of Sale (POS) module. Built for a Colombian business context (currency: COP, locale: es-CO).

- **Backend**: NestJS 11 + Prisma 6 + PostgreSQL, running on port 3001
- **Frontend**: Next.js 16 (App Router) + React 19 + TailwindCSS v4, running on port 3000

## Commands

### Backend (`/backend`)
```bash
npm run start:dev       # Development with hot reload
npm run build           # Production build
npm run start:prod      # Run production build
npm run test            # Unit tests (Jest)
npm run test:e2e        # End-to-end tests
npm run test -- --testPathPattern=<file>  # Run single test file
npm run lint            # ESLint with auto-fix
npm run seed            # Dry-run of the two test orgs (Prueba PRO, Prueba BASIC); seed:apply writes, seed:verify counts
npm run cleanup:orgs    # Delete whole organizations by id (dry-run; --apply + CLEANUP_CONFIRM)
npx prisma migrate dev  # Run migrations
npx prisma studio       # Open Prisma Studio GUI
```

### Frontend (`/frontend`)
```bash
npm run dev    # Development server
npm run build  # Production build
npm run lint   # ESLint
```

## Environment Setup

Backend requires a `.env` file in `/backend/`:
```
DATABASE_URL="postgresql://admin:admin123@localhost:5432/inventario_db"
JWT_SECRET="your-jwt-secret"
PORT=3001
CORS_ORIGIN="http://localhost:3000"
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
```

Frontend uses `NEXT_PUBLIC_API_URL` (defaults to `http://localhost:3001/api`).

## Architecture

### Backend Structure

NestJS modules under `backend/src/`:
- `auth/` — JWT authentication: login, refresh, organization selection, session cookies. There is no registration endpoint; the role and CSRF guards live in `common/guards/`
- `products/` — `products.controller.ts` (CRUD, search, quick-search, low-stock) and `product-images.controller.ts` (image upload and matching)
- `sales/` — Sale creation with multi-payment support (CASH/CARD/TRANSFER); `receipts/` — receipt PDFs
- `purchase-orders/`, `suppliers/`, `expenses/`, `customers/`, `categories/`, `tasks/`, `users/`, `cash-registers/`
- `loans/` — money and inventory loans; `payroll/` — employees, shifts and payroll
- `locations/` — sites; `transfers/` — stock transfers between sites; `inventory/` — per-site stock helper
- `alerts/` — alert feed and history; `whatsapp/` — WhatsApp sessions, webhook and deliveries
- `business-modules/` — optional capabilities per organization; `electronic-invoicing/` — internal fiscal document state (no routes, sends nothing to DIAN yet)
- `reports/`, `exports/`, `imports/`, `settings/`, `cloudinary/`
- `admin/`, `billing/`, `plan-limits/` — platform administration, subscriptions and plan quotas
- `common/`, `config/`, `testing/` — shared guards, configuration and test helpers; `backfill/`, `provisioning/`, `seeding/`, `org-cleanup/` — planners for CLI scripts
- `prisma/` — Singleton `PrismaService` shared across all modules

**Auth flow**: The frontend keeps the access token in memory (`lib/session.ts`), never in `localStorage`, and sends it as `Authorization: Bearer`, the only place the API reads it from (`JwtAuthGuard` + `JwtStrategy`). The refresh token travels in an httpOnly cookie and never appears in a response body; after a page reload it restores the session. Mutating requests without a Bearer header must pass the global `CookieCsrfGuard`. `AGENTS.md` has the full description.

**Role system**: `OrgRole` has exactly three roles — `ADMIN`, `CASHIER` and `INVENTORY_USER`. `ADMIN` inherits `CASHIER`; `INVENTORY_USER` inherits nothing. `SUPER_ADMIN` is a platform pseudo-role derived from `User.isSuperAdmin`, not an `OrgRole`. Authorization is enforced in the backend with `@Roles(...)` + `RolesGuard`; the `DashboardLayout` route-role map is display only and never a security boundary. `AGENTS.md` has the full description.

**Database**: PostgreSQL via Prisma. Key models: `User`, `Product`, `Category`, `Customer`, `Sale`, `SaleItem`, `InventoryMovement`, `AuditLog`, `Organization`, `OrganizationUser`. Organization settings have no model of their own: they are the `Organization.settings` JSON column, guarded by `settingsVersion`. Products use optimistic concurrency (`version` field).

### Frontend Structure

Next.js App Router under `frontend/src/`:

**Pages** (`app/`): `login`, `register` (explains that accounts are created by invitation; it has no form), `dashboard`, `pos`, `inventory`, `sales`, `customers`, `suppliers`, `purchase-orders`, `categories`, `expenses`, `loans`, `employees`, `payroll`, `locations`, `transfers`, `reports`, `alerts`, `tasks`, `profile`, `settings` (one subroute per section), `users` (redirects to `/settings/team`), `admin`, `offline` (service worker fallback). The root page redirects to `/dashboard` or `/login`

**Data fetching**: All server state via TanStack Query (React Query v5). Custom hooks in `hooks/` wrap `api` client calls (e.g., `useProducts`, `useSales`). The `api` singleton in `lib/api.ts` is an Axios instance with auto-JWT injection and 401-redirect handling.

**Layout**: `DashboardLayout` wraps all authenticated pages. It renders the `Sidebar` and enforces role-based redirects. Mobile uses a slide-over sidebar; desktop uses a fixed 256px sidebar with `lg:ml-64` main content offset.

**UI Components** (`components/ui/`): `Button`, `Input`, `Card`, `Modal`, `Select`, `Badge`, `ConfirmDialog`, `ImageUpload`. All accept a `className` prop and use the `cn()` utility (clsx + tailwind-merge).

**Styling**: TailwindCSS v4 with CSS variables for theming. Variables defined in `globals.css` under `:root` (light) and `.dark` (dark mode). Key tokens: `--primary` (teal), `--terracotta` (accent), `--card`, `--border`, `--muted`. Theme toggled via `ThemeContext` which sets a `dark` class on `<html>`.

**Fonts**: One family — Inter — self-hosted (latin subset) via `next/font/local` from `frontend/src/app/fonts/inter-latin.woff2`, exposed as `--font-sans-face`, so production builds never request Google Fonts. There is no mono family: `globals.css` declares no `--font-mono`, and identifiers (SKU, barcode, sale/PO/receipt numbers, NIT, phone, account and document numbers) ride Inter with tabular figures through `.id-text`; money, counts and percentages use `.stat-number` / `tabular-nums`. **Dates and times are the exception: they render in proportional figures** — no `tabular-nums`, no `.stat-number`, no `.id-text` — and only a line mixing a date with money or a count keeps tabular figures. The only fixed-width text is a literal command the reader may retype (`.code-text`), which borrows the platform stack. Scale: body and table cells `text-sm` (14px), labels/metadata/helpers `text-[13px]`, micro-labels (chips, badges, kbd hints, table header captions) `text-xs` (12px — the floor), summary values one step above their label (`text-xl`, `sm:text-[28px]`).

**POS module**: Maintains client-side cart state with favorites (persisted to `localStorage` under `pos_favorite_product_ids`), paused sales, multi-payment splits, and receipt PDFs via `openReceiptPdf` / `downloadReceiptPdf` from `hooks/useReceipt.ts`.

**Contexts**: `AuthContext` (user, organization and session actions; the JWT stays in `lib/session.ts`), `ThemeContext` (dark/light), `ToastContext` (notifications).

## Key Conventions

- **Every authenticated, organization-scoped route MUST carry `@UseGuards(..., OrganizationRequiredGuard)` (plus `JwtAuthGuard` + `@Roles`).** This guard is the tenant boundary: without it, `user.organizationId` can arrive `undefined` and the Prisma fallback pattern `...(organizationId ? { organizationId } : {})` silently degrades into a **cross-tenant, all-organizations query** (see `docs/security/FINDINGS.md`, SEC-002). Only platform `SUPER_ADMIN` routes (`admin/*`, `whatsapp/intelligence`) and pre-auth routes (`auth/*`, WAHA webhook, health) may omit it. If you add a controller or endpoint, include the guard or there must be an explicit, commented reason; new services must scope every read AND every write (`where: { id, organizationId }`), never a conditional-org fallback. See `AGENTS.md` for the full convention set.
- `cn()` from `lib/utils.ts` for conditional Tailwind class merging — always use this instead of string concatenation
- `formatCurrency(amount)` for COP formatting; `formatDate/formatDateTime` for es-CO locale
- `getApiErrorMessage(error, fallback)` for extracting user-facing error messages from Axios errors
- Backend DTOs use `class-validator` decorators; the global `ValidationPipe` is set in `configureErrorHandling` (`backend/src/app-configuration.ts`), which `main.ts` calls
- All API endpoints are prefixed with `/api` (`app.setGlobalPrefix('api')` in `configureApp`, `backend/src/app-configuration.ts`)
- Prisma migrations live in `backend/prisma/migrations/`; the only seed is `backend/prisma/seed-test-orgs.ts` (two test organizations, «Prueba PRO» on PlanType.PRO and «Prueba BASIC» on PlanType.BASIC, one ADMIN each, identical locally and in production; never add another seed — extend its plan in `src/seeding/test-orgs-seed.plan.ts`)
