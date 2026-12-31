# #112 — Scope suspension to organization sessions
Branch: fix/112-org-session-revocation from aa18bef9; single-pr to master, one auth slice (~220 authored lines).
Checks: backend Jest on meperpos_test, lint, plugin, build, Playwright smoke.

## Specs
S1. Refresh reuse recovery only ever consumes the direct replacement lineage of the presented token, within the same organization and session family.
S2. A password change revokes existing access and refresh sessions for the changed account.
S3. Organization suspension invalidates sessions scoped to the suspended organization and does not revoke unrelated-organization sessions for members with multiple organizations.
S4. The organization-status guard enforces read-only access for suspended organizations after authenticated organization context is available.
S5. Automated acceptance scenarios cover refresh reuse recovery, password-change revocation, and organization suspension with multi-organization members.
S6. Add a regression with one user in two organizations: revoke access in A and verify that A is rejected while B can still use and refresh its session. Keep intentional account-wide revocation distinct. This is the session-specific follow-up to #55.


## Tasks
- T1 [S1–S6] Done — DeepSeek bounded writer (orchestration + context backstop); Astra design and diff review. Commit pending.
- T2 [S1–S6] In progress — Astra checks, independent verification and native review. Commit pending.
- T3 [S1–S6] Pending — Astra single PR and CI. Commit pending.

## Log
L1. Leé completa la skill `ciclo` (`~/.agents/skills/ciclo/SKILL.md`) y seguila para este pedido. Respondeme en español, con el formato de su Output Contract.

Pedido: Ataca el issue #112 y estas en una sesion mix con Astra como orquestador y tomador de desiciones arquitectonica, de design, etc. Por mira lo que los workers deepseek hacen con tus indicaciones por eso tambien es importante que seas acotado con las instrucciones.
L2. #112 owner comment 8266446843 identifies AC3. Existing family liveness, rotation, password reset and post-auth interception cover S1/S2/S4; preserve them. Use the existing session writer lock and the caller's transaction for suspension; never advance global User.tokenVersion for this operation. No schema change.
L3. RED: B profile 401 instead of 200 after A suspension. GREEN: 10/10 session tests, 159 caller tests and build. Parent reviewed full diff, removed redundant fixture version resets and verified A remains rejected after reactivation (10/10). Frontend lint and plugin passed. Risk: item 2 (session revocation); also item 4 (serialized rotation).
