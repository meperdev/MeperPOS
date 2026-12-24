# Feature: ui-mejoras

Section-by-section UI improvement of MeperPOS: same brand, flows and information architecture. Not a redesign.
Branch `feat/ui-mejoras` from `origin/master` 14a3efa1 (worktree `MeperPOS-worktrees/ui-mejoras`). Delivery: `ask-on-risk`, one slice per section; push and PR only when the user asks.
Checks, in `frontend/`: `npx vitest run <files>`, `npm run test`, `npm run lint:ci`, `npx tsc --noEmit`, `npm run build`. Screens: the isolated `e2e/` stack, never the developer database.

## Specs

- S1 (user): "Quiero mirar un no redesign, pero si cambiar cosas a mejora, componentes, tablas, graficos, visuales, animaciones, optimizacion, etc."
- S2 (user): "Quiero mejorar modularmente cada seccion para actualizarlo con lo ultimo de diseño".
- S3 (user): "esta tarea sera tratada en un worktree aparte y tu delegaras con las instrucciones acotadas y revisando que los diseños pasen."
- S4 (user): "priorizar en usar skills y ante todo el antislop por favor."
- S5 (user choice): "Mejora visible, misma marca": "Mismos colores y flujos; mejores tablas, gráficos, jerarquía, densidad y microanimaciones."
- S6 (user choice): pilot section is the "Dashboard".
- S7 (user): "mantener o mejorar este tooltip del grafico de barras [...] y la dinamica de las barras con cada categoria". The screenshot shows: date "27 De Nov", day total "$ 1.394.000", then one row per category with its color swatch and amount (Accesorios $ 132.000, Filtros $ 500.000, Frenos $ 30.000, Luces $ 12.000, Mecánica $ 720.000), next to the bar stacked by category. None of that content or interaction may be removed.
- S8 (parent design for S7, category chart; seen in the baseline screenshots):
  1. A category with no sales on a day draws nothing. Today `minPointSize={2}` paints phantom slivers for zero values, so an empty day looks like it sold. A positive but tiny amount keeps its 2px minimum.
  2. The plot fills the card. Today its height is fixed at 300 and leaves about 100px of dead space at `lg`.
  3. Tooltip date reads "27 de nov", not "27 De Nov".
  4. Tooltip rows follow the stack from top to bottom, so the list reads like the bar. Keep date, total, swatch, name and amount; add each category's share of the day as muted text.
  5. The hovered or keyboard-active day stays at full strength and the other days dim.
  6. A category legend under the plot (swatch and name): hover or focus highlights that category across every day, a tap or click pins it (`aria-pressed`) and a second one releases it. Clicking a day still opens its detail dialog.
  7. Axis text is 12px or more.
  8. Loading shows a skeleton, a failed request shows `ErrorState` with retry, a window without sales shows an empty message. None of them renders bare axes as if sales were zero.
  9. Bars may grow in once per loaded range, 400ms at most, and never with `prefers-reduced-motion`, the Recharts tooltip animation included.
- S9 (parent design for S5, remaining dashboard cards; seen in the baseline screenshots):
  1. "Salidas hoy" is not an alarm: "$ 0" renders in red inside a red border today. Use neutral ink. A rise in expenses must not be a green delta, nor a fall a red one.
  2. The delta says what it compares with ("vs. ayer") and uses es-CO decimals ("-46,2%", not "-46.2%").
  3. No KPI or total shows 0 while its request loads, nor after it fails.
  4. The payment total is never cut: the donut shows "$ 1.189…" today. Shares add up to 100% (today 76 + 2 + 23).
  5. "Productos más vendidos" shows the figure the server ranks by. Today it reads 9, 5, 8 und., which looks out of order.
  6. Payment methods, "Gastos por pagar" and "Tareas abiertas" get loading and error states with retry; a failed request never reads as empty.
  7. Dashboard cards use the shared `Card`; a card that does nothing on click has no hover effect.
  8. "Gastos por pagar": one link to expenses instead of two buttons to the same place, no "Total pendiente" that repeats a single row, and a gap between the description and the amount on a phone. Rows are divided lines, not tinted boxes inside a card. Same row treatment for tasks, without the shopping bag icon.
  9. Screens that render `MetricCard` without a sparkline do not load Recharts for it. Payroll, admin, transfers and reports keep their markup, except for the decimal format of 2.

Constraints (project rules, they win over any skill default):
- `AGENTS.md` and `docs/design-system/POLISH_DECISIONS_2026_11.md`: palette tokens, 12px type floor, proportional dates, tabular money, sentence case Spanish copy, no gradients, no hover scale, no `transition-all`, no backdrop blur.
- `unslop-ui` ships its own neutral palette and right-aligned tabular dates: do not apply those two.
- The server owns every number that becomes money; no backend changes.
- `feat/suscripciones-cierre` is unmerged and touches POS, locations, settings and admin organization detail: those sections go last.

## Tasks

- [x] T1 (S3, S5): baseline screenshots of the dashboard, light and dark, desktop and phone. Route: parent. Evidence: `/tmp/ui-mejoras/shots/before`, no horizontal overflow at 1440 or 390.
- [x] T2 (S7, S8): category chart and its tooltip. Route: worker, parent reviewed on screen. Commit f0f891f9.
- [x] T3 (S5, S9): KPI cards and the remaining dashboard cards. Route: worker, parent reviewed on screen. Commits c59b90a9, c6035496.
- [ ] T4 (S4, S5, S6): pilot review with before/after screenshots; the user sees the pilot before it becomes the standard. Route: parent. Status: blocked until the user looks at the pilot.
- [ ] T5 (S2): sales, customers, suppliers, categories; shared `Table` improvements land with sales. Status: pending.
- [ ] T6 (S2): purchase orders, expenses, reports. Status: pending.
- [ ] T7 (S2): inventory. Status: pending.
- [ ] T8 (S2): tasks, payroll, loans, employees, transfers. Status: pending.
- [ ] T9 (S2): POS, locations, settings, admin. Status: blocked until `feat/suscripciones-cierre` is merged into master.

## Log

- L1 (original request, verbatim): "Quiero mirar un no redesign, pero si cambiar cosas a mejora, componentes, tablas, graficos, visuales, animaciones, optimizacion, etc. Quiero mejorar modularmente cada seccion para actualizarlo con lo ultimo de diseño Opus 5.6 jeje. COmo arrancamos? REcuerda que esta tarea sera tratada en un worktree aparte y tu delegaras con las instrucciones acotadas y revisando que los diseños pasen. Tambien priorizar en usar skills y ante todo el antislop por favor. COmo arrancamos?"
- L2 (decision): the user chose "Mejora visible, misma marca" and "Dashboard" as pilot.
- L3 (user, verbatim): "SOlo una aclaracion, mantener o mejorar este tooltip del grafico de barras [Image #1] y la dinamica de las barras con cada categoria". Added as S7.
- L4 (evidence): preview stack is the throwaway e2e Postgres (55433) with the test-org seed (180 sales, 6 categories), backend 3101, `next dev` 3100. S8 and S9 come from its screenshots plus the code.
- L5 (follow-up, not in scope): `TodayStats` asks for expenses by calendar month, limit 100. In the first days of a month the 7-day series and "yesterday" miss the previous month. Report to the user.
- L6 (parent review on screen, 1440, 1280, 1024 and 390): the workers' tests were green, the screens were not. Fixed: KPI money cut at 1024 (four columns only from `xl`), "Estado" outside the recent sales card, truncated product names (chart takes the full row below `xl`), filler footers ("del día", "Sin base vs. ayer"), legend off the title keyline, chart placeholder at a third of the width, error boxes nested in cards.
- L7 (bug found, commit c59b90a9): with the API down the panel reloaded forever, all queries every ~7s, and never showed an error. Entry in `docs/bug-rules/2026-12-23-dashboard-reload-loop.md`.
- L8 (checks): full suite 2456 passed in 288s before the last fixes, dashboard and `MetricCard` tests rerun green after them; tsc and eslint clean. Amounts of 8 and 9 digits fit at 1280 and 390. Review assess: medium, not due.
- L9 (slice boundary): slice 1 (dashboard) is 2cb448df..c6035496, about 2100 changed lines, over half of them tests. Choose the delivery shape when publishing.
- L10 (user, verbatim): "1. Se marca cunado se clickea asi [Image #1] y cuando entro a una barra se mueve ligeramente, se ve de fondo." Reproduced: the browser outline on the focused plot, and a 15px shift when `Modal` hides the scrollbar. Fixed at the root in `Modal` and in the chart. Full suite 2460 passed.
- L11 (user, verbatim): "UNa cosa, hay un mejor tipo de barra para las categorias? o sea algo que no se vea como una barra de word 2012". Three artboards in `MeperPOS-worktrees/design/grafico-categorias/` (outside the repository): 01-bloques-separados (recommended), 02-una-categoria, 03-areas. Waiting for the user's choice.
