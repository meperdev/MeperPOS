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
- S10 (user chose artboard `01-bloques-separados`, "Bloques separados"; visual spec `MeperPOS-worktrees/design/grafico-categorias/01-bloques-separados.html`):
  1. The category that sold most in the range is the base of every bar, then downwards in sales; ties go alphabetically. Legend in the same order, tooltip from the top of the bar down. Each category keeps the color it has today.
  2. Bars take 56% of their day up to 52px with 7 days or fewer, 68% with more.
  3. Segments are separated by a gap (2px with 7 days or fewer, 1px with more), with 2px and 1px corners; the top of the bar has 5px and 3px corners. A small sale stays visible after the gap.
  4. With 7 days or fewer each bar with sales shows its total above ("$98k", "$1,4M"), only when the label fits its day, so amounts never overlap on a phone.
  5. Grid lines are solid and faint, the baseline is clearer. "Últimos 7 días" is plain muted text, not a badge.
  6. Everything in S7 and S8 still holds.
- S11 (user): "Mejora el modal que dfespliega el grafico de barras y hazlo mas grande para evitar generar scroll y organizalo".
- S12 (parent design for T5, shared rules of the four list pages; seen in the baseline screenshots):
  1. No table needs horizontal scrolling with 704px of width (a 1024px screen beside the sidebar). Secondary data folds under the main one or leaves the table; nothing disappears from the detail or edit view.
  2. Identifiers (sale number, document, NIT, phone, account) and money are never cut with an ellipsis.
  3. The table card ends at its last row instead of stretching over empty space. Cells of a row share one vertical center.
  4. Status colors mean a status. Payment methods, customer segments and categories are not statuses.
  5. An empty result under a search or filter says so and offers to clear it; only a truly empty list says there is nothing registered. A failed request shows `ErrorState` with retry.
  6. Column headers carry `scope="col"`. Money and counts use `TableCell numeric`.
  7. The default view, the view toggle, permissions, click targets, filters and queries do not change. No client-side sorting.
- S13 sales: the row fits by folding the date under the number and the method under the total below `xl`, where seller and site leave the table (from 1400px since the parent review: nine columns cut the names at 1280); the header reads "N°". Cards lead with number, customer and total; date, seller, site and method are quiet lines without a label each, one line long. "Efectivo" and "Tarjeta" use neutral ink. A page of cards is always whole rows (today 9 cards over 4 columns).
- S18 (user, L18): sales opens as a table by default on a computer; phones keep cards and whoever chose a view keeps it.
- S14 customers: segment badges are neutral except VIP, in the brand tint; "Inactivo" is muted, never red. The badge does not take room from the name or the document.
- S15 suppliers: S12.5 for the failed request, which today reads "No hay proveedores registrados". The bank chip sits above, and account type, number and copy button share one line. Phone and email take one line each. In cards the status shows only for an inactive supplier, so names have room.
- S16 categories: one neutral icon treatment for all. In the table the product count and the tax are plain figures; the count still opens the products dialog. The tax does not repeat the percent sign with an icon.
- S17 one scroll lock for the app: `Modal`, `BottomSheet`, the mobile drawer and the receipt sheet share it. The page behind never shifts, and closing them in any order never unlocks early nor leaves the page locked.
- S19 purchase orders list (S12 applies): in cards the order total is never cut and leads; supplier name whole on up to two lines, the badge beside the order number, no truck icon tile. Units appear once (the progress line has them). A date without a value is not printed. The two date filters have visible "Desde" and "Hasta" labels. The table ends at its last row.
- S20 purchase order detail and form: one primary action at a time (after a partial receipt it is "Recibir pendientes"). The facts (supplier, dates, author) are one divided definition list, not boxes inside a card, two columns on a wide screen and compact on a phone. A failed order or product search says so with retry instead of "Sin resultados". Copy uses "tú" ("No tienes", never "No tenes").
- S21 expenses (S12 applies): the row fits at 704px and at 960px; the description folds under the label and "Saldo" stays on one line under the total. A settled card says it is paid once and prints its date once; a missing supplier is not printed. The summary carousel stays as it is (the user likes it: "Me gustan como se ven las cards de la informacion general de cada categoria de salia") but a failed summary shows an error with retry instead of loading forever.
- S22 reports, same sections in the same order ("Me sirve") and cards beside cards of their own size:
  1. The period is stated by its filter; the header badge and the chip that repeat it go. If the server adjusts the range, that stays visible.
  2. A fall in expenses is not red and a rise is not green. Percentages use es-CO decimals ("45,3%").
  3. No box inside a box inside a card: inner groups are divided rows or columns without their own border. The low stock and pending order chips keep their marks.
  4. The three tables fit at 1280px and at 390px without sideways scroll.
  5. A failed request never reads as "Sin ganancia por producto" nor as zero.
  6. Category and payment bars follow the approved chart: 2px gaps between segments, soft corners, and hover or focus on a legend row highlights its segment. Costs in the breakdown use neutral ink; only the result has color.
  7. Figures inside the comparison bars reach screen readers.
- S23 inventory page (S12 applies):
  1. The table fits 704px: SKU and category as a quiet second line under the name, cost under the sale price below the width where every column fits. Units and prices never wrap. Status only when it says something: low stock, service, inactive, or every state when the filter is not "Activos".
  2. A search or filter without results says so and offers to clear it. "No hay productos aún" is only for an empty inventory. The result count is the total, not the rows of the page.
  3. Creating a product with several sites explains that stock is set per site after creating it, instead of pointing to a section that is not there.
  4. The product dialog keeps its order, image first, and its footer stays in view while the fields scroll. An inactive product offers to reactivate it from the dialog, not "desde la tarjeta". "Utilidad" is neutral, and red only when the sale loses money.
  5. A failed categories or sites request says so with retry; it neither shows empty selects nor unlocks the stock field of an organization with several sites.
  6. Low stock uses the warning tone everywhere, the filter button included. On a phone that button says "Stock bajo".
- S24 product card, only in inventory mode (the POS card does not change): the price is the strongest text at every width, the category is neutral text, normal units are neutral and only low stock or none has color, a service is neutral. "Activo" is not printed on every card; inactive, low stock and offers keep their mark.
- S25 stock by site and stock adjustment: figures line up under their headers, no sideways scroll at 390px, and shared buttons and segmented control instead of raw ones.
- S26 (T8, all five pages; S12 applies): a calendar day is shown as that day. Employee start dates, shift dates, loan due dates in the detail and task due dates stored as midnight UTC read one day earlier today (database 2024-12-23, screen "22 de diciembre de 2024"). Use the calendar-day formatters; a task due date with a real time keeps its local day.
- S27 tasks: rows are reachable and operable by keyboard; titles get two lines on a phone; one color per state everywhere ("En curso" is orange in one place and blue in another); the metric cards lose their filler helpers and the dot on "Activas"; the detail is divided rows, not boxes in a card; "Eliminar" is quiet. A timeline that loads or fails says so, never "Todavía no hay eventos". The breakpoint of the two-column layout does not change.
- S28 payroll: employee names, money and the kind of payment are whole in cards and metrics at every width; the balance appears once per card; the table folds to fit 704px. A failed or pending employees request never reads as "Empleado sin nombre". Dates as `dd/mm/yyyy` and money with ",00" stay (deliberate).
- S29 loans: amounts, balances and names are whole; balance and paid amount appear once per card ("me espere los prestamos como cards, mas lindo que una grilla": cards stay and stay the default). The table folds to fit 704px. Cards and rows work with the keyboard. Status and search only look at the current page, because the server does not filter them: the copy says so and never claims there are no loans. The history shows the newest events (today it stops at the 20 oldest). A settled balance has no warning color.
- S30 employees and transfers: names, phones, dates and routes whole in cards; status only when it is not the normal one in employees; empty values are not printed as "Sin registrar" lines; no tinted tiles. Shift money uses `CurrencyInput`. Tables fold to fit 704px. Transfers: "2 ítems · 70 und." without a label repeating it, no "Limpiar" in the filter bar (the "Todas" options already do it), but an empty filtered result offers to clear. Failed sites, summaries and product searches say so with retry.
- S31 (T9, all): S12.2, S12.4, S12.5 and S26 apply. A page whose request fails says so with retry and never loads forever. One primary action per view. Copy uses "tú". Raw enum values are never printed.
- S32 POS screen (user, earlier: "al menos de 4 columnas" for products, "que no parezcan chubbys"): site and register share one compact row with the title, not two full rows; at 1440px with the sidebar open products show 4 columns and at least 8 products at 1000px of height, with whole prices. At 1024px the cart title and its buttons do not overlap. The customer picker searches every customer through the server (today it only looks at the 10 newest) and works with the keyboard. A category or service filter without products says so and offers to clear it.
- S33 POS payment: the summary adds up line by line: subtotal before discounts, minus every discount (per line and for the sale), plus taxes, equals the total. Today the subtotal is already net and the same discount is printed again. A line that is zero is not printed. The amounts charged and sent do not change. The receipt dialog uses divided rows and names a sale without payments correctly.
- S34 POS cart: names readable on two lines, amounts never cut, percentages with es-CO decimals. Sizes, controls and the approved segmented payment control stay. In the four-column POS the product card keeps its SKU whole and its marks inside (parent review): normal units are quiet text, as approved in inventory, and only low stock or none has color.
- S35 sites: each register shows its name; its actions fit the card at every width (today the name is invisible and the buttons cover the next card). A failed or pending registers request is not "Sin cajas". Empty address and phone are not printed. Site names whole.
- S36 settings: general, invoicing and purchase orders stop loading forever when their request fails. A failed import is never shown as a success and an import without news is neutral. Billing payment dates and WhatsApp report dates show their calendar day, and "today" is the day in Bogotá. Team is a section of settings, not a page inside a page; names and emails whole; "Inactivo" is neutral. A failed team request is not "No hay usuarios".
- S37 admin: plan and billing status in Spanish and once per view; no sideways scroll at 390px; a failed change of status, plan, role or data says so; a failed request is not "no encontrada"; counters do not show 0 while loading or failed.
- S38 small pages: the sale detail follows the purchase order detail (divided facts, "N°"); alert names and SKUs whole; the profile status comes from the account, or is not shown; login, register and organization choice only change where S12 or S31 is broken.

Constraints (project rules, they win over any skill default):
- `AGENTS.md` and `docs/design-system/POLISH_DECISIONS_2026_11.md`: palette tokens, 12px type floor, proportional dates, tabular money, sentence case Spanish copy, no gradients, no hover scale, no `transition-all`, no backdrop blur.
- `unslop-ui` ships its own neutral palette and right-aligned tabular dates: do not apply those two.
- The server owns every number that becomes money; no backend changes.
- `feat/suscripciones-cierre` is unmerged and touches POS, locations, settings and admin organization detail: those sections go last.

## Tasks

- [x] T1 (S3, S5): baseline screenshots of the dashboard, light and dark, desktop and phone. Route: parent. Evidence: `/tmp/ui-mejoras/shots/before`, no horizontal overflow at 1440 or 390.
- [x] T2 (S7, S8): category chart and its tooltip. Route: worker, parent reviewed on screen. Commit f0f891f9.
- [x] T3 (S5, S9): KPI cards and the remaining dashboard cards. Route: worker, parent reviewed on screen. Commits c59b90a9, c6035496.
- [x] T10 (S10): separated blocks in the category chart. Route: worker, parent reviewed on screen (1440, 1280, 390, light, dark, amounts in millions, 7 to 30 days and back). 123 dashboard tests green. Commit 5b439eaf.
- [x] T4 (S4, S5, S6): pilot review with before/after screenshots; the user sees the pilot before it becomes the standard. Route: parent. Approved by the user (L14).
- [x] T11 (S11): day detail dialog. Route: parent. RED 3, GREEN 126 dashboard tests; on screen at 1440, 1366 (12 categories) and 390 without scroll.
- [x] T5a (S17, S12.6): shared scroll lock and `Table` header scope. Route: worker. Commits 0ad26372, 2009af56.
- [x] T5b (S12, S13): sales. Route: worker. Commits 02690b8e.
- [x] T5c (S12, S14): customers. Route: worker. Commits 4b8a4176.
- [x] T5d (S12, S15, S16): suppliers and categories. Route: worker. Commits 0d63dd98.
- [x] T6a (S12, S19): purchase orders list. Route: worker. Commit b1b55904.
- [x] T6b (S12, S20): purchase order detail and form. Route: worker. Commit bb48098e.
- [x] T6c (S12, S21): expenses. Route: worker. Commit 1bc150df.
- [x] T6d (S22): reports. Route: worker. Commit c2cc5013.
- [x] T7a (S12, S23): inventory page. Route: worker. Commit 41367c4b.
- [x] T7b (S24): product card in inventory mode. Route: worker. Commit 65c0f35e.
- [x] T7c (S25): stock by site and adjustment. Route: worker. Commit b0cc1127.
- [x] T8a (S12, S26, S27): tasks. Route: worker. Commit 7797e4f6.
- [x] T8b (S12, S28): payroll. Route: worker. Commit 534817ed.
- [x] T8c (S12, S26, S29): loans. Route: worker. Commit 9916c77c.
- [x] T8d (S12, S26, S30): employees. Route: worker. Commit df8dcb07.
- [x] T8e (S12, S30): transfers. Route: worker. Commit a3205807.
- [x] T9a (S31-S33): POS screen and dialogs. Route: worker. Parent reviewed on screen.
- [x] T9b (S34): POS cart pieces. Route: worker. Parent reviewed on screen.
- [x] T9c (S31, S35): sites. Route: worker. Parent reviewed on screen.
- [x] T9d (S31, S36): settings forms, data and WhatsApp. Route: worker. Parent reviewed on screen.
- [x] T9e (S31, S36): team and billing. Route: worker. Parent reviewed on screen.
- [x] T9f (S31, S37): admin. Route: worker. Parent reviewed on screen.
- [x] T9g (S31, S38): sale detail, alerts, profile, access pages. Route: worker. Parent reviewed on screen.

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
- L12 (user): handed off `design/grafico-categorias/01-bloques-separados.html`; 02 and 03 stay as alternatives. Added S10 and T10. The due native review and the verification of the `Modal` fix (aff907a2) run after T10.
- L13 (review of 49f67758..1eedcee9, `Modal` escalated as item 3): independent verifier met 6/6 in a browser and could not break it. Native review approved with the reliability lens, no findings (lineage review-264685610f0b5c69). Pre-existing, not changed: the receipt sheet (`useReceipt.ts:217`), `BottomSheet` and the mobile drawer lock the scroll on their own, so the page can still jump there; take the receipt sheet with the sales section (T5).
- L14 (user, verbatim): "Mejora el modal que dfespliega el grafico de barras y hazlo mas grande para evitar generar scroll y organizalo[Image #1] de resto todo bien." The rest of the pilot is approved as the standard. Added S11 and T11.
- L15 (evidence for S12-S17): `/tmp/ui-mejoras/shots/ventas-antes`. At 1024px the tables overflow by 404 (sales), 169 (customers) and 177px (suppliers). Kept as a suggestion for the user, not changed: opening sales as a table by default on desktop.
- L16 (follow-up, out of scope): a 429 or a dropped connection on `/auth/refresh` closes the session, because `lib/api.ts` treats every refresh failure as a dead session.
- L17 (parent review on screen, 1920 to 390): no table overflows at 1440, 1280 or 1024. Fixed after the workers: sales columns fold below 1400px, "Sin sede" is not printed on cards, customers' email has room, and table mode no longer scrolls the page (the row count ignored the 32px page padding). Full suite 2562 passed. Pending: independent verification and native review of the shared units (T5a), and the user's answer on opening sales as a table on desktop.
- L18 (user, verbatim): "Si, continua", answering: open sales as a table on desktop (added as S18, done with its loading shape), approve the four list pages, continue with purchase orders, expenses and reports, and prepare the session fix as a separate change (branch `fix/session-transient-refresh`, worktree `MeperPOS-worktrees/sesion-refresh`).
- L19 (verification of T5a): counting, order and release of the scroll lock met; `Table` scope met. Known and older than this branch: below 1024px with a classic scrollbar the fixed top and tab bars still widen 15px behind a dialog, and going back leaves an open receipt on the new page. Found and fixed: "Siguiente" could get stuck in table view when rows differ in height (36d9c413).
- L20 (bug in production, fixed): purchase order lines joined `subtotal` and `taxAmount` as text ($ 91.200 read $ 912.000). Own commit here and own branch `fix/purchase-order-line-total` from master.
- L21 (evidence for S19-S22): `/tmp/ui-mejoras/shots/compras-antes` and `/tmp/ui-mejoras/shots/t6-antes`.
- L22 (T6, parent review on screen at 1440, 1280, 1024 and 390): no table overflows; amounts and suppliers whole. The first launch of the workers was cut by a crash of the host process; the second reused the tests it had left. Full suite 2630 passed. Primary action for received or cancelled orders is "Repetir pedido" (worker's reading of S20, kept).
- L23 (session fix, own branch `fix/session-transient-refresh`, 90410268): independent verifier met R1-R4 and found no way to duplicate or lose a sale. The login form no longer waits for retries. Pending: native review. Found, older than the fix and not changed: a non-POS write from a stale tab can be sent as another user who signed in in a second tab (`lib/api.ts` refresh-and-retry); proposed to the user as its own change.
- L24 (evidence for S23-S25): `/tmp/ui-mejoras/shots/inv-antes`. The table overflows 67px at 1024 and the site table 92px at 390. For the user, not changed: cashiers see cost and margin in inventory.
- L25 (T7, parent review on screen at 1440, 1280, 1024 and 390): no overflow; "Eliminar definitivo" made quiet and last on a phone, since the fixed footer had made it the loudest button. Full suite 2665 passed. "Activo" leaves the inventory card (an earlier agent decision in product-card-refinement.md, not a user quote).
- L26 (evidence for S26-S30): `/tmp/ui-mejoras/shots/t8-antes`; database checked: employee start 2024-12-23 shown as 22.
- L27 (T8, parent review on screen at 1440, 1280, 1024 and 390): no overflow, dates match the database. Changed by the parent: loan balances warn only when overdue and the type tile is gone, the "Pagos" metric shows from `xl` only, "Valor base" in employee cards. Full suite 2747 passed.
- L28 (open, for the user): cashiers see cost and margin in inventory; protection of non-POS writes between two users of one browser; publishing the urgent fixes first. Pending before publishing: native reviews (scroll lock, session) and the e2e smoke. Server-side status and search for loans would need a backend change.
- L29 (e2e smoke on 3bb4a0d4, production build, own database on 55434): 7 of 7 passed, login, cash sale listed in /sales, lost-response replay, product creation and session restore included.
- L30 (user: "Bueno continua", "Ya continua"): native reviews approved without findings, session fix (risk, resilience, reliability; lineage review-a11b8403a339abab) and scroll lock with page sizing 05477f70..2009af56 (reliability, resilience; lineage review-84dd01c41b9f8385). Urgent fixes published as their own PRs: #435 (purchase order lines) and the session fix, both with the e2e smoke or focused tests green locally. GitHub Actions does not start jobs since about 2026-12-14: "your account is locked due to a billing issue".
- L31 (delivery plan for this branch): chained PRs by section, cut at commit boundaries: dashboard ..a8d4c5c8; shared scroll lock and page sizing ..2009af56 plus 36d9c413; sales, customers, suppliers and categories ..6bdb2cfa; purchase orders, expenses and reports ..bbbcc9ae; inventory ..41367c4b; tasks, payroll, loans, employees and transfers to the tip. Held until CI can run and the user has looked at the screens.
- L32 (user, verbatim): "Mergealo y continúa". PRs #435 and #436 cannot be merged yet: master requires four checks, enforced for admins too, and GitHub starts no job because of billing. The protection is not bypassed. T9 no longer waits for the merge of `feat/suscripciones-cierre`: this branch, `feat/ui-mejoras-operacion`, joins it with `feat/ui-mejoras` locally (c718e3aa, no conflicts).
- L33 (evidence for S31-S38): `/tmp/ui-mejoras/shots/op-antes`, preview on ports 3300 and 3301 with its own database (55435).
- L34 (2026-12-24, crashes explained): the host ran out of memory at 21:53 and 01:42 (11 GB, no swap) because too many workers, the suite, two previews and a browser ran at once. Now two workers at a time, no suite beside them, and previews in their own capped units (`/tmp/ui-mejoras/preview.sh`).
- L35 (T9, parent review on screen at 1440, 1280, 1024 and 390): no overflow. POS with a line discount: 94.700 - 10 + 17.991,1 = 112.681,1, equal to the total. Found and fixed: the profile form never loaded the account (older than this branch). Not covered: `StatusBadge` has no Spanish label for `OPEN` and `CLOSED` sales.
- L36 (final check on f954d5d6, all sections joined with `feat/suscripciones-cierre`): tsc and lint clean, suite 2893 passed, e2e smoke 7 of 7 on a production build.
