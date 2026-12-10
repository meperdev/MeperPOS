# Suscripciones: cierre

Finish the subscription module: an automatic lifecycle, payments tied to a plan price and a covered period, quotas nobody can bypass, a truthful downgrade, and the nine findings S-01…S-09 of `informes/depuracion-suscripciones-informe.md` (audit of 2026-12-03, still present on `026888c1`).
Worktree `MeperPOS-worktrees/suscripciones-cierre`, branch `feat/suscripciones-cierre`.

## Specs

S1. User request, verbatim: "Necesito terminar subscripciones. Entonces revisemos que hay, que quedo mal, que toca ajustar y que falta por terminar :)" and "TOdo en un worktree aparte".

S2. Lifecycle. User decision, verbatim: "Automático: TRIAL vencido → PAST_DUE → SUSPENDED" with grace "7 días".
- The existing daily job (`backend/src/billing/billing.scheduler.ts`, midnight Bogotá) performs the transitions; it is no longer a no-op.
- `TRIAL` with `trialEndsAt` in the past → `PAST_DUE`, `pastDueAt = now`, `billingStatus = OVERDUE`.
- `ACTIVE` whose paid period ended (`paidUntil` in the past, S3) → `PAST_DUE`, same fields.
- `PAST_DUE` with `pastDueAt` older than 7 days → `SUSPENDED`, revoking sessions exactly like the SuperAdmin suspension (`admin.service.ts updateStatus`). A `PAST_DUE` org without `pastDueAt` gets `pastDueAt = now` (its 7 days start now), never an immediate suspension.
- Safety (parent decision, no data rewrite): a `TRIAL` without `trialEndsAt` and an `ACTIVE` without `paidUntil` are left untouched (legacy, pending the operator's backfill). The grace length lives in one constant.
- An expired trial therefore stops writing through the existing `PAST_DUE` read-only rule.

S3. Payments. User decision, verbatim: "Precio fijo por plan + período cubierto"; prices: "Lo defino después (placeholder configurable)".
- `PLAN_PRICES` lives in one constant per plan with placeholder values marked pending; the amount is not validated against it yet. The billing page shows the plan price or that it is pending.
- A payment records the covered period (`periodStart`, `periodEnd`, `periodEnd > periodStart`). Registering a `PAID` payment sets `Organization.paidUntil = max(paidUntil, periodEnd)`.
- S-02: an amount of 0 or negative is rejected (DTO and service, and `min` in the web form); rejected input leaves records and the organization unchanged.
- S-04: the payment row and the organization update happen in one transaction; a retried request with the same idempotency key creates no second row and returns the first.
- A `PAID` payment on `TRIAL`, `PAST_DUE` or `SUSPENDED` sets `ACTIVE`, `billingStatus = PAID`, `pastDueAt = null`.

S4. Quotas. User decision, verbatim: "Sí, siempre respeta cupos" (question: "¿El SuperAdmin (alta de miembros, imports) debe respetar los cupos del plan?").
- S-01: imports (single and multi-sheet) cannot exceed the product quota (nor users/customers), enforced on the server.
- The SuperAdmin adding members to an organization respects the user quota; to exceed it, the plan is raised first.
- S-05: two concurrent creates cannot exceed a quota (re-check inside the write, not only in the guard).
- S-06: deactivating or removing a product, customer, cash register or user refreshes the cached count.

S5. Downgrade PRO→BASIC. User decision, verbatim: "avisar y deshabilitar cajas"; which ones: "Las que no tengan sesión abierta primero" (if every excess register has an open session, the newest go first).
- S-07: excess cash registers are really deactivated and their IDs kept in the downgrade flags; upgrading to PRO reactivates exactly those and clears the flags.
- The billing-page banner appears only when the current plan is `BASIC` and a flag is actually set, and its text states what really happened.

S6. S-03: changing a member's role from the SuperAdmin panel cannot demote the primary owner nor leave an organization without an `ADMIN` (same invariants as `users.service.ts`).

S7. S-09. User decision, verbatim: "Corregir el copy (no se borran usuarios)". The deletion dialog says accounts remain and only the memberships of that organization are removed.

S8. S-08: provisioning a SuperAdmin account rejects an invalid email and never reports success for an account that cannot sign in (an inactive account is reactivated or the run fails with a clear message).

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S3, S5 (banner) | writer: payments, period, prices, billing page; migration (Risk item 1) | `da8b254d` |
| T2 | S4 (S-01, S-05, S-06) | writer: quota enforcement in plan-limits, imports and entity services | `86e4eed3`, `9f3cc67b` |
| T3 | S4 (admin members), S5, S6, S7, S8 | writer: admin service + admin UI + provisioning | `66196b9e`, `9f3cc67b` |
| T4 | S2 | after T1: lifecycle in the billing scheduler (Risk item 1) | `a449d329` |
| T5 | all | parent: full suites, docs, verify, native review | |

## Log

L1. "Necesito terminar subscripciones. Entonces revisemos que hay, que quedo mal, que toca ajustar y que falta por terminar :)" — then "TOdo en un worktree aparte".
L2. Read-only exploration on `026888c1`: S-01…S-09 still present; nothing produces `PAST_DUE`/`OVERDUE`; an expired trial keeps writing; no plan price; remote branches `fix/medios-auth-password-subscription` and `settings-refactor-pr6-updateplan-merge-helper` already merged.
L3. Decisions: lifecycle automatic, 7 days grace; price per plan + covered period, prices later (placeholder); SuperAdmin respects quotas; downgrade warns and disables registers, those without an open session first; S-09 fix the copy only.
L4. Writers T1, T2, T3 returned with focused tests green (T1 backend 27, frontend 14; T2 216 unit + 3 int; T3 admin 123, provisioning 44, admin page 34).
L5. The schema has no cash sessions (`CashRegister` has no session relation), so "Las que no tengan sesión abierta primero" has nothing to read and reduces to the user's own fallback: the default register and the oldest are kept, the newest are deactivated. T3's speculative `hasOpenCashSession` field was removed (parent).
L6. Parent: `addOrganizationMember` moved to `assertCanCreateWithinTx` inside one transaction (S-05 for SuperAdmin additions); T2's fail-open `?.` calls and the `typeof $executeRaw` fallback removed so the quota re-check can never be skipped silently.
L7. Independent verification per unit: T1 met (advisories A1 sub-centavo, A2 paidUntil race fixed); T2/T3 blockers (fail-open stubs, downgrade outside the transaction, provisioning email, member error order, unlimited creates without lock, member-removal cache) fixed and re-verified with real-DB probes; T4 met with no blockers.
L8. Full suites: frontend 2415/2415, tsc, lint:ci 0 errors, eslint-plugin, backend build green. Backend int suites `loans.pos-fiscal`, `sales.service.int`, `purchase-order-documents.int` fail only under parallel workers with Serializable conflicts (P2034/40001); reproduced on the base commit `026888c1` — pre-existing, not caused by this branch (follow-up: run int specs serially / map 40001 in loans).
L9. Native review of `da8b254d` (lineage `review-87d11d26530a0d1f`) stopped: reviewer `review-reliability` hit the 120 s stream-idle bound; the user will raise `GENTLE_PI_REVIEW_RELAY_IDLE_TIMEOUT_MS` and authorized one retry.
