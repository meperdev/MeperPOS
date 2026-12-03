# Archivo: notas de depuración modular de MeperPOS (2026-12)

Rama huérfana de archivo. No es código del producto y no se mergea a master.
Fecha: 2026-12-02. Origen: PC meper-arch de Santiago, para dejar el trabajo local disponible en el remoto antes de pasar a trabajar con la VPS.

Contenido:
- `informes/`: depuracion-ventas-informe.md y depuracion-auth-informe.md (de MeperPOS-worktrees/).
- `_briefs/`: briefs, prompts y resultados de los agentes (MeperPOS-worktrees/_briefs/). Se excluyeron los `*.log`.
- `odd/tasks/worktrees/`: notas sin seguir de los worktrees medios, depuracion (auth-logout-pending) y graves-sesion.
- `odd/tasks/main-checkout/`: copias de multisedes.md, roles-redesign.md y test-accounts-reset.md del checkout principal (los originales no se tocaron).
- `odd/prs/`: copia de odd/prs/ del checkout principal.

Ramas relacionadas: `archive/depuracion-auth-nov25` (3 commits de fix/auth-logout-pending que no están en master).
Se revisó con rg que no haya tokens, claves ni contraseñas: solo hay menciones en prosa, ningún valor.
