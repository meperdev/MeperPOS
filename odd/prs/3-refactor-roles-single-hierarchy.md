Title: refactor(auth): one role table for the guard, the services and the frontend
Base: feat/retire-member-role · Head: refactor/roles-single-hierarchy
URL: https://github.com/meperdev/MeperPOS/pull/408
## What and why

The role hierarchy was restated in four places, and they disagreed: `RolesGuard`, the alert feed, the frontend's `getEffectiveRoles`, and about 25 hand-written service checks. This PR changes no permission; it gives them one source.

- `backend/src/common/guards/role-hierarchy.ts` + `role-hierarchy.table.json` are the table. It is validated at load (every role has a row that includes itself, and no unknown names), and unknown values like `constructor` map to themselves.
- `RolesGuard` and the alert feed read it; the frontend reads an identical copy, pinned by a contract test. SUPER_ADMIN's bypass is an explicit rule on both sides.
- 25 service-level checks (payroll, loans, inventory loans, sales scope, transfers, locations, users import, WhatsApp admin) ask `hasEffectiveRole`.
- `permission-matrix.spec.ts` calls the real `RolesGuard` for every route × role and snapshots the result (220 routes). A permission change now shows up as a snapshot diff.

## Trust stack

- [x] Not a fix (refactor + structural test)

## Acceptance evidence

```text
$ backend full jest on disposable PostgreSQL 17     # 274 suites, 5344 tests passed
$ frontend npx vitest run                            # 230 files, 2393 tests passed
$ independent verifier: 7,336 RolesGuard decisions identical to master; 220/220 matrix rows match metadata and guard
$ differential: 19 + 6 rewritten predicates × all role values (incl. undefined, unknown, 'constructor') → 0 differences
$ frontend differential: every role list the frontend passes × 9 user roles → only command-palette.ts:172 differs, unreachable for OWNER/ADMIN
$ mutation: breaking RolesGuard or the matrix fixture turns the matrix spec red
$ nest build ships dist/src/common/guards/role-hierarchy.table.json
$ npm run lint:ci                                    # backend 0 errors, frontend 0 errors
```

Gentle AI native review: approved and acknowledged (risk + reliability lenses), plus a reviewed follow-up.

## Semáforo (suggested)

- [x] **Rojo** — authorization architecture

> Agents never merge. An agent opens the PR and leaves the merge to a human.

## Chain Context

| Field | Value |
|-------|-------|
| Chain | Roles redesign |
| Position | 3 of 5 |
| Base | `feat/retire-member-role` |
| Depends on | #407 |
| Follow-up | #409 — collapse OWNER into ADMIN |
| Review budget | 812 / 400 → **size:exception requested**: 224 lines are the generated snapshot (~588 authored). Each commit is one reviewable rule with its tests; splitting further leaves halves that do not stand alone. Review commit by commit. |
| Ends with | one role table, read by every authorization check |

```text
master
 └── #406 fix/users-edit-sends-role
      └── #407 feat/retire-member-role
           └── 📍 #408 refactor/roles-single-hierarchy
                └── #409 feat/collapse-owner-admin
                     └── #410 feat/collapse-owner-migration
```

- Includes: hierarchy table and loader, guard/alerts/frontend/services wiring, permission matrix.
- Excludes: any permission change.

