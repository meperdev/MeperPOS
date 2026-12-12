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

S3. Payments. User decision, verbatim: "Precio fijo por plan + período cubierto"; prices: "Lo defino después (placeholder configurable)", later set (L21): "80k el pro 60k el basic" (COP).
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

S9. Plan redesign. User decisions, verbatim: "Dos planes: BASIC y PRO"; BASIC "Pequeño negocio real (recomendado)" = "Sedes: 1, Cajas: 2, Usuarios: 5, Productos: 1.000, Clientes: ilimitados"; PRO "Hasta 3 sedes" and "Sí, todo lo demás ilimitado".
- Site limits changed by the user (L11), verbatim: "basci 2 sedes, pro 5" — BASIC 2 sites, PRO 5 sites.
- `PLAN_LIMITS` holds these numbers plus a new `locations` limit; `LimitType` gains `locations`, counted over active sites.
- Creating a site respects the quota like the other creates (guard + in-transaction re-check under the plan-limit lock; SuperAdmin included).
- The billing page shows the sites usage bar.
- The test-org seed and the tests that pin limit numbers follow the new numbers.

S10. Plan-only features. User decision, verbatim: "Facturación electrónica DIAN, WhatsApp (reportes y asistente)" are exclusive to PRO; on BASIC: "creo que no he usado nada de eso por que solo hay uno funcional y no ha usado anda de eso asid que no poasa nada, igual si algo apagalo".
- On BASIC, activating electronic invoicing or WhatsApp is rejected, and both behave as off at runtime even if a stored setting says on (covers existing BASIC orgs and PRO→BASIC downgrades without a data migration).

S11. Sites can be inactive. User decisions, verbatim: "Se desactivan las sedes sobrantes"; inactive site "Solo lectura; se puede sacar el stock": "POS: no aparece / Ventas/compras/ajustes: bloqueados / Transferir stock HACIA ella: bloqueado / Transferir stock DESDE ella: permitido / Reportes e historial: visibles / Usuarios asignados solo a ella: sin sede operativa (aviso)".
- Manual deactivation by the org admin: "No, solo por plan".
- The default site is never inactive (when the admin pauses it, the default moves first; S12).

S12. Over the site limit. User decisions, verbatim: "El admin elige cuáles conservar" and, until the admin chooses, "Solo opera la principal hasta que elija".
- Rule computed at runtime (no data migration): when an org has more active sites than its plan allows, only the default site operates; the others behave as inactive (S11) until the admin chooses.
- The org ADMIN chooses which sites to keep and which to pause. User decision (L11), verbatim: "pueden seleccionar cual conservar y cual pausar. UNa vez nada mas." Any sites may be kept (total within the limit, at least one STORE); if the current default is paused, a kept STORE becomes the default. The rest become inactive and are marked as deactivated by plan. The choice is accepted only while the org is over its limit, so it happens once per over-limit episode.
- Upgrading reactivates exactly the sites deactivated by plan, within the new limit.

S13. Per-site cash registers. User decision, verbatim: "Si cada sede tiene su caja".
- Every `CashRegister` belongs to one site (`locationId`, same organization); existing registers move to the organization's default site (migration, no data loss).
- Creating a register requires a site of the organization; the POS only offers the registers of the checkout site.
- Register quotas stay per organization (S9: BASIC 2, PRO unlimited).
- Registers of an inactive site (S11/S12) cannot be used for sales.
- Scope (user, L12): "Cajas por sede + elegir caja al cobrar". Registers are managed on the Sedes page; the POS chooses a register of its site; the sale records `cashRegisterId` (validated: same org, active, belongs to the sale's operational site). Register name unique per site; one default register per site. Downgrade keeps registers of operational sites first.
- Out of scope: opening/closing/cash count per register.

S14. Review follow-ups (user, L16: "Si, advisores primero"). Each rule quotes the native-review claim it resolves.
- Migration: "creates the partial unique index ... without first normalizing duplicate defaults, so such an organization aborts the whole transactional migration." The `cash_register_site` migration keeps one default register per site (earliest `createdAt`, then `id`) and demotes the rest, without deleting any register.
- Register update: "clears existing defaults and promotes the target register with separate non-transactional statements" and "Moving a register to another site without supplying a name skips the per-site name conflict check". A register update is one transaction; a move whose current name already exists at the target site returns the same 409 as a rename, with no change.
- Register reactivation: "An organization admin can bypass the cash-register plan quota by reactivating an inactive register". Reactivating a register at the register limit returns the plan-limit 403 and leaves it inactive.
- Last ADMIN: "Concurrent demotions of the last two non-primary ADMIN members can both pass the new guard". Demoting or removing an ADMIN re-checks the ADMIN count inside one transaction under an organization lock, so concurrent requests can never leave the organization without an ADMIN.
- Product reactivation: "Product reactivation sets active to true and consumes a quota slot but performs no in-transaction quota recheck". Reactivating a product at the product limit returns the plan-limit 403 and leaves it inactive.

S15. Remaining review follow-ups (user, L19: "seguimos con advisors"). Each rule quotes the claim it resolves.
- Migration tie-break: "The specified secondary ordering by id for equal createdAt values is implemented in the new UPDATE but no test inserts an equal-createdAt duplicate pair". The migration test pins that, with equal `createdAt`, the smallest `id` stays default.
- Global user orphan: "Concurrent ADMIN removals of the same user from two organizations can both count the other organization's still-uncommitted membership, both skip global-user deletion, and orphan the global user account". Concurrent removals of one user from different organizations delete the global account exactly when its last membership goes.
- SuperAdmin member removal: "`AdminService.removeOrganizationMember` has no last-ADMIN guard at all". Removing the last ADMIN through it is rejected with "Cannot remove the last admin of an organization" and nothing changes, under the same organization lock as the other role changes.
- Register name race: "Cash move-vs-concurrent-create name race could surface P2002/500 instead of 409". A register create or update that loses a name race returns the same 409 "Cash register with this name already exists".
- Payment amount: "Amounts greater than 99999999.99 pass the finite, minimum, and two-decimal checks and then overflow the precision 10 scale 2 amount column, producing a server error instead of a validation error". Amounts above 99999999.99 are rejected with a 400 validation error and nothing is stored.
- Scheduler isolation: "All sequential bulk transitions and the per-candidate suspension loop share one whole-job catch. A thrown bulk update or per-candidate transition aborts independent later work for that run" and "Scheduler failure logging retains only the error message, dropping the stack and the identity of the failing sequential step". Each lifecycle step runs and fails independently, and a failure log names the step and keeps the stack.

S16. Every remaining review advisory (user, L22: chose "Todo, incluida legibilidad"). Each item quotes its claim; the fix is the smallest change that makes the claim false, with a test where behavior changes.
- Behavior:
  - B1 imports gate: "The single-file import gate rejects the entire file from the current count plus the raw parsed row count, so duplicate or invalid rows that would never create a product and a stale high cached count can falsely reject an import whose successful creates would fit, while a stale low count lets the gate pass and produces partial per-row quota errors instead of a whole-file rejection."
  - B2 customers plate path: "For a create with a motorcycle plate, the new quota check runs inside the pre-existing Serializable transaction ... the loser can be rolled back with a serialization failure after wasted insert and plate-sync work instead of the intended deterministic quota rejection."
  - B3 add member email race: "A concurrent addition of the same new email can miss the intended ConflictException path ... causes a unique-violation failure instead of the already-member conflict."
  - B4 unlimited lock wait: "a waiting create whose caller transaction keeps the short default timeout can abort while queued behind a long holder instead of completing once the holder commits, a new transient failure for previously lock-free PRO creates."
  - B5 scheduler timeout: "No timeout override ... Prisma default 5s for the scheduler tx spanning revoke's findMany + 2 updateMany. A pathologically large org could roll back daily and never suspend."
  - B6 site-choice dialog: "on a slow sites response it first renders empty and later arrives with no principal preselected, leaving Confirm disabled"; "When the request commits on the server but the response is lost, the catch block reports that the choice was not saved and invites a retry ... no plan-limits refetch happens on error"; "cancelling while the choice request is in flight closes the dialog as abandoned while the already-sent request still commits"; "if that query fails the admin gets no dialog, strip or banner and no retry affordance on the locations page".
  - B8 cross-org add member (verifier, L23): "cross-org concurrent same-new-email gives P2002 at admin.service.ts:959 ... per-org locks don't serialize". Both organizations end up with the member and one account; never a 500.
  - B9 customer document race (verifier, L23): "concurrent same-document creates give P2002 500". The loser gets the existing duplicate-document 409.
  - B10 reactivation budget (verifier, L23): "reactivations keep Prisma defaults ... a >5s queue behind a downgrade aborting". Product and register reactivations and add-member use the shared quota transaction options.
  - B7 register dialog: "The create and rename dialog trims the entered name and silently returns when only whitespace was entered, leaving the dialog open with no feedback."
- Test gaps (pin existing behavior through public interfaces): loan cancel-release at a non-operational origin releases stock; transfer cancellation whose origin became non-operational restores stock; the plan-choice HTTP route (binding, ADMIN guard, array/UUID validation); BASIC stored-on loan completion through the loan service completes without a fiscal document; site-choice dialog rejection keeps it open with an error; the real plan-choice hook payload and invalidations (incl. plan-limits key); the suspended banner copy and styling; the plan-limits response includes `locations`; the import retry-at-quota and create-throws-quota branches with their status and row error; the downgrade concurrent-create test asserts the quota rejection, not any truthy reason.
- Readability: plan-limits T8 placeholder comments; the copied always-allow plan-limit stub in five specs; the http quota helper naming/shared flag; two different unlimited-sentinel guards (admin and locations page `limit >= 0`); hand-maintained limit-type lists; PosSiteGate local `hasOperationalSite` redeclaration; `LocationSite` flag precedence undocumented; duplicated register BadRequest literal in sales; `useCreateSale` positional site/register params; duplicated cash-register invalidation block; duplicated rename mutation path in `SiteCashRegisters`; migration spec SQL-splitting assumptions undocumented; POS remembered-register key read once at mount.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S3, S5 (banner) | writer: payments, period, prices, billing page; migration (Risk item 1) | `da8b254d`, `639fce88` (review correction) |
| T2 | S4 (S-01, S-05, S-06) | writer: quota enforcement in plan-limits, imports and entity services | `7158331b`, `0d3534b8` |
| T3 | S4 (admin members), S5, S6, S7, S8 | writer: admin service + admin UI + provisioning | `645466cf`, `0d3534b8` |
| T4 | S2 | after T1: lifecycle in the billing scheduler (Risk item 1) | `74279510`, `86e74d71` (review correction) |
| T5 | all | parent: full suites, docs, verify, native review | `78c1094c` |
| T6 | S9 | writer: new limits + `locations` quota + billing sites bar + seed/tests | `e4eee532` |
| T7 | S10 | writer: PRO-only electronic invoicing and WhatsApp (activation rejected and runtime off on BASIC) | `f013dbe2`, `b38aca10` |
| T9 | S13 | after T8: `CashRegister.locationId` migration + create/POS by site (Risk item 1) | `88d30bf3`, `2a091e5f` (review correction), `04e4c489` |
| T8 | S11, S12 | after T6: `Location.active` + deactivated-by-plan marker (migration), inactive-site enforcement across POS/sales/purchases/adjustments/transfers, over-limit runtime rule, admin choice endpoint + UI, reactivation on upgrade (Risk item 1) | `f485c1fb`, `dd5bbd10`, `3680434b` |
| T10 | S14 (migration) | writer: normalize duplicate default registers in the `cash_register_site` migration (Risk item 1) | `1b18e1b9` |
| T11 | S14 (register update, reactivation) | writer: transactional register update, name check on move, quota on reactivation (Risk item 4) | `9785efb9`, `a04adcd5` |
| T12 | S14 (last ADMIN) | writer: serialize ADMIN demotion/removal under an org lock (Risk items 2, 4) | `1d37b108`, `ff766a06`, `a04adcd5`, `35ddaf54` |
| T13 | S14 (product reactivation) | writer: in-transaction quota re-check on product reactivation (Risk item 4) | `3be7e59c`, `ff766a06` |
| T14 | S15 (migration tie-break) | writer B: migration spec only | `6624eac0` |
| T15 | S15 (global user orphan) | writer A: user-level lock in member removal (Risk items 1, 4) | `d19764f8` |
| T16 | S15 (SuperAdmin member removal) | writer A: last-ADMIN guard in `removeOrganizationMember` (Risk item 2) | `d19764f8` |
| T17 | S15 (register name race) | writer B: map the register name unique violation to 409 | `b3f585ec` |
| T18 | S15 (payment amount) | writer C: amount upper bound in payment validation | `b596be75` |
| T19 | S15 (scheduler isolation) | writer D: per-step isolation and logging in the billing scheduler (Risk item 1) | `d9ce9271` |
| T20 | S16 B1, imports test gap | writer: imports gate + import quota branch tests | |
| T21 | S16 B2, B4, plan-limits payload test, plan-limits readability | writer: customers plate quota + plan-limits wait + limit-type lists | |
| T22 | S16 B3, downgrade test assertion, admin unlimited guard | writer: admin add-member race + admin readability | |
| T23 | S16 B6, site-choice tests, banner test, locations/POS gate readability | writer: frontend sites | |
| T24 | S16 B7, cash-register/POS/sales-hook readability | writer: frontend registers + POS | |
| T25 | S16 loans/transfers/plan-choice test gaps, locations spec readability | writer: backend tests | |
| T26 | S16 B5, sales literal, migration spec comment | writer: scheduler timeout + small backend readability | |
| T27 | S16 B1 (multi-sheet barcode) | writer: imports multi-sheet DB-barcode gate | |
| T28 | S16 B8, B10 (add-member) | writer: admin cross-org add-member race | |
| T29 | S16 B9, B10 (reactivations) | writer: customers document race + reactivation options | |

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
L10. User asked: "Bueno partamos primero con el comentario que me das de que de por si el plan basic es chico. primero acomodemos entonces los planes poprque hay algo que tambien toca ver y es que ahora hay sedes, no?". Exploration: sites (`Location`) have no plan limit and no active flag; only counts differ between plans (no feature is plan-gated); `CashRegister` has no site; downgrade logic assumes BASIC. Decisions in S9-S12; runtime over-limit rule and runtime feature gating chosen by the parent to avoid data migrations.
L11. T8 backend done (predicate `isOperationalSite`, choice endpoint, upgrade reactivation). User, on whether a BASIC admin may keep a non-default site: "cambio de plans, basci 2 sedes, pro 5 y pueden seleccionar cual conservar y cual pausar. UNa vez nada mas." Parent decision: undoing prior operations at a non-operational site (sale cancellation, transfer cancellation to origin, POS-loan cancel-release) stays allowed so money and stock are never stranded; new operations there are rejected.
L12. T8 independently verified (no blockers; races probed on a real DB, committed as `t8-verify.int.spec.ts`). Advisory: downgrade does not take the `locations` lock (recoverable by the runtime rule). Exploration: cash registers are only a quota count today (no UI, no POS selection, no sale column). User chose "Cajas por sede + elegir caja al cobrar".
L13. T9 verified (migration, register validation, lock ordering and races on a real DB; no deadlock); its findings (null register 500, default-move 500, registers on warehouses/paused sites) fixed in `04e4c489`. Full suites after T6-T9: frontend 2450/2450, backend 5742 passed with only the authorization-matrix row and permission snapshot missing for `POST /locations/plan-choice` (added).
L14. User: "AHora si haz la revision nativa ya reinicie el server de gentle-shell, estamos en lo de las subs y planes." The single retry of lineage `review-87d11d26530a0d1f` (`da8b254d`) completed: CRITICAL `R4-idempotency-retry-payload-mismatch` (an edited payment retried after an ambiguous failure reused the idempotency key, so the service returned the first record and the page reported success). User chose to correct on a detached worktree at `da8b254d`; fix `639fce88` binds the key to the submitted payload (RED test first). Targeted validator approved, authority burned. Branch rebased onto the fix, so the later commit hashes above changed. Advisory follow-up `R3-001`: amounts above 99999999.99 overflow `Decimal(10,2)` and return a 500 instead of a validation error.
L15. User: "SI" (continue with the native reviews of the remaining commits). Each commit was reviewed alone on a detached worktree (`baseRef` = its parent, committed-only), escalating the named high-risk item. Approved: `7158331b` (review-cc2dfdba7f309bf0), `645466cf` (review-8340ac626a4751be), `0d3534b8` (review-f64d7d651c16615d), `f013dbe2` (review-8022d94860fd377e), `e4eee532` (review-43e8ded353981560), `b38aca10` (review-48e94518688df027), `f485c1fb` (review-48212a17f8cb526e), `dd5bbd10` (review-5c977acce904394d). Corrected then approved: `74279510` (review-c5f5d673c25569a9; CRITICAL `R4-suspended-revocation-not-retried`, fix `86e74d71`: the suspension commits only after session revocation, so a failed revocation leaves the org PAST_DUE and the next run retries) and `88d30bf3` (review-ad79b85a57ca12c7; CRITICAL `R3-001`, fix `2a091e5f`: `cashRegisterId` left out of the sale request-key hash so a retry naming another register replays instead of selling twice). Not due by native assess (medium, under budget): `3680434b` (tests only), `04e4c489`; docs-only commits not reviewed. The branch was rebased twice onto the fixes, so later hashes changed. Advisory findings are separate follow-ups (notably: register reactivation bypasses the register quota; cash-register default swap is not transactional; migration aborts on duplicate default registers; product reactivation skips the quota re-check; concurrent last-two-ADMIN demotion race). The integration pin "creates a new sale when the same requestKey names another register" added in `04e4c489` contradicted the R3-001 fix and was removed from that commit (fixup).
L16. User: "Si, advisores primero" (fix the review advisories before publishing). Scope: the five advisories named in the reply (duplicate default registers in the migration, non-atomic register default swap, register reactivation quota bypass, last-two-ADMIN demotion race, product reactivation quota). Exploration also found `UsersService.remove` with the same count-then-delete race (same rule, included in T12) and `AdminService.removeOrganizationMember` without a last-ADMIN guard (not requested; reported, not changed).
L17. T10-T13 implemented by four parallel writers (RED observed per rule), committed separately and natively reviewed: `1b18e1b9` (review-1753ed61d1e07ec0), `9785efb9` (review-a8058cc2fcf348e2), `1d37b108` (review-68e085e45383db1b), `3be7e59c` (review-f169b657682263a5), all approved. Two of their advisories reopened the same S14 rules and were fixed in `ff766a06` (review-ddf83d70a3f2ff94, approved): "The unlocked early path trusts a pre-transaction non-ADMIN read, so a concurrent promotion can make a stale demotion write remove the last remaining ADMIN" (now only a promotion to ADMIN skips the lock) and "Two overlapping reactivations of the same inactive product can fail spuriously at the quota boundary" (the product is re-read under the lock). Remaining advisories, not changed: equal-createdAt tie-break untested in the migration spec; concurrent ADMIN removals of one user from two organizations can orphan the global user; `AdminService.removeOrganizationMember` has no last-ADMIN guard.
L18. Independent verification of T10-T13 + `ff766a06`: migration, register update, register reactivation and product reactivation MET; last ADMIN UNMET: "UsersService.remove decides ADMIN-ness on the pre-transaction read ... 3/20 rounds ended with 0 ADMINs". Fixed in `a04adcd5` (every removal decided on the locked re-read, admin-removal permission re-checked when the member became ADMIN; same-register concurrent reactivation no longer gets a spurious 403), natively approved (review-4010581f442d484c) and re-verified MET (0/20 rounds with 0 ADMINs). Its residual advisory (a promotion committing between the locked re-read and the delete escaped the permission check) closed in `35ddaf54`: promotions also run under the users lock; approved (review-17db670d9ad3c1db).
L19. User: "seguimos con advisors" (continue with the remaining review advisories). Scope: the six open advisories listed in the previous reply (S15). `PLAN_PRICES` stays null: it needs prices from the user, not an advisory.
L20. T14-T19 implemented by four parallel writers (RED observed per rule; T14 is a test for existing behavior, shown to fail on a flipped tie-break), committed per unit and verified independently: all six S15 bullets MET, no blockers. Native review: `d19764f8` approved (review-be5d92e277b19c09), `d9ce9271` approved (review-e84b83ada69844d6); `b3f585ec` and `b596be75` not due (medium); `6624eac0` test only. Verifier advisories, pre-existing at baseline and not changed: "AdminService paused in-tx while UsersService removes other org -> account remains, 0 memberships, because AdminService takes no user lock by design" (S7: SuperAdmin removal keeps accounts) and a refresh-session rotation racing the global account delete can abort the removal with a deadlock error (now atomic, so the membership is restored).
L21. User: "80k el pro 60k el basic" and "Y no queda nada por fixear?". `PLAN_PRICES` set to BASIC 60000 and PRO 80000 COP (billing page shows them; payment amounts are still not validated against the price, as S3 documented); READMEs updated.
L22. User chose "Todo, incluida legibilidad" for the remaining items (behavior bugs, test gaps and readability from all review rounds). Not included: behavior that is by design or pre-existing and accepted (SuperAdmin removal keeps the global account, S7; refresh-session vs account-delete deadlock aborts atomically; paid-after-row-locked forced re-login; org-cleanup vs cron deadlock window).
L23. T20-T26 committed (`7a7e70ed`..`27cb3fe9`); full backend (2855) and frontend (2463) suites and both tsc builds green. Independent verification: B2-B7 MET; B1 UNMET for multi-sheet: "ProductHandler deliberately defers DB-barcode collisions to create ... a whole sheet falsely rejected whose real creates fit". Also reported as pre-existing advisories and added as B8-B10 under the user's "Todo" choice.
