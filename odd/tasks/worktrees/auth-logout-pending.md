# Keep an unconfirmed sign-out from silently restoring a session
Branch: `fix/auth-logout-pending` on `5d6fc93`. Delivery: `ask-on-risk`; local work only, no push or PR.
Runner: Vitest/React/HTTP-boundary probes; independent verification and native review for Auth risk.

## Specs

- S1: «Aplica tu recomendacion»

## Tasks

- T1 · S1 · inline · blocked at native review · Risk: item 2 (session boundary); item 4 (old requests can collide with new sign-in) · commit `055e749`.

## Log

- L1: Aplica tu recomendacion
- L2: Accepted scope is A3 only. Sign out locally immediately; keep noncredential logout intent across a reload; do not silently restore it; if server confirmation is missing, show «No pudimos confirmar el cierre de sesión» and offer «Reintentar». Confirmation dismisses the warning; explicit successful sign-in is allowed and an old retry must not sign out the new session. A1/A2 already landed locally on the base branch; no A4/A5/A6 work, token format or credential persistence changes.
- L3: Baseline RED: 4 Vitest failures (reload, visible pending state and retry ordering), then 2 Jest failures (credential-free retry rejected and controller rewrote cookies). The narrow backend change is required for a lost acknowledgement after the first response has already cleared all browser cookies. Only an empty logout is a no-op; partial cookies and body credentials keep CSRF protection.
- L4: Browser intent is noncredential state; a matching acknowledgement hides the warning, and silent restore stays off until explicit sign-in. Check current intent before dispatch and before applying refresh/401 results. A Web Lock orders cooperating same-origin tabs; fallback orders requests within one tab only. Without writable storage persistence is unavailable, although the current tab still leaves locally. No automatic retries.
- L5: Frontend suite 2,165 passed, then 46 final focused probes and frontend typecheck passed; backend production typecheck, both lints, both ESLint rule suites, 126 focused Auth/CSRF tests and bug-log checks passed. The 21 unchanged compatibility probes matched baseline exit codes/output after correcting missing files in the baseline fixture. Full backend and independent verifier pending. Forecast ≈610 changed lines in one coupled A3 slice: browser intent/UI/API plus credential-free HTTP acknowledgement and regressions; separate publication decisions remain out of scope.
- L6: Full backend Jest on disposable PostgreSQL 17 exited 0: 5,207 passed, 17 skipped (263 suites passed, 2 skipped), with the pre-existing open-handles warning. HTTP covered a bodyless retry returning 201 without Set-Cookie and a missing-CSRF request still returning 403 without Set-Cookie. Both full suites passed; the latest focused frontend run covers the subsequent defensive render masking and typing refinements. Playwright smoke was not run; nothing published.
- L7: Independent verification met S1: 46 frontend tests, 126 Auth/CSRF tests and 28 independent probes passed. Probes covered both dispatch orders, storage/acknowledgement fencing, stale Axios traffic, and real HTTP with and without cookies (including an independent session staying usable). Captured one deterministic Web Locks branch regression in the candidate, using a faithful lock stub; real two-tab browser behavior was not exercised.
- L8: Final frontend typecheck, focused lint and 47/47 focused tests passed with the Web Locks regression. Backend production typecheck passed; the all-files typecheck exits 2 with the same 29 existing diagnostics (same normalized source locations, codes and messages); the scratch baseline had one extra missing-fixture diagnostic. Both existing-contract probe groups exited 0 and matched.
- L9: Committed A3 behavior/tests/docs locally in `055e749` (base `5d6fc938d4a71091ceffe89d98a65b73c594a7cf`, 647 authored diff lines in 15 paths per native assessment). Native review due: high (item 2). This slice is separate from the earlier A1/A2 commits; none published.
- L10: Native review `review-19736207768d2fe5` ended escalated (`unknown_causality`, `R3-001`), not approved. The refuter marked `R1-retry-clears-new-cookies`, `R1-volatile-retry-revokes-new-session`, `R3-002` and `R4-web-lock-stall` corroborated by static evidence (`probe unavailable on pi`); these are not executed reproductions. Current bound status exposes an untracked-selection input rather than a correction slot or a release continuation. The sole untracked file is this intent/tracking document, not candidate code; the original run already selected exclude. No retry, fresh lineage, correction edit, or publication. Next step: resolve the review authority through an explicit supported continuation before any new review.
- L11: Removed the dedicated PostgreSQL container (A3 and verifier databases) and verifier scratch after verification; cleanup exited 0. No changes for A4 or A5.
