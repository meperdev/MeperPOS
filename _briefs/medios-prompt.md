# MeperPOS — bugs MEDIOS pendientes (auth, ventas/stock, reportes)

Santiago aprobó (1 dic 2026, America/Bogota) que arregles los bugs medios que quedan. Trabajás como agente de código en este worktree. Kiroi no escribe código; vos sí.

## Contexto y límites

- Worktree: `/home/meper/Projects/MeperPOS-worktrees/medios` (HEAD detached en `origin/master` 4eb62e0, incluye #419 y #420). Creá una rama nueva por PR, siempre desde `origin/master` actualizado (`git fetch origin` primero).
- Repo: `meperdev/MeperPOS`
- Informes de referencia (solo lectura): `/home/meper/Projects/MeperPOS-worktrees/depuracion-ventas-informe.md` (módulo 1) y `/home/meper/Projects/MeperPOS-worktrees/depuracion-auth-informe.md` (módulo 2). Resultado de los graves: `_briefs/graves-sesion-resultado.md`.

**Prohibido:**
- Tocar el checkout principal `/home/meper/Projects/MeperPOS` (rama `feat/multisedes`, cambios sin commitear). No trabajes ahí.
- Postgres de desarrollo en el puerto 5432. El Supabase local en 54322 sí se puede usar.
- Merge, auto-merge, force push, cambios de settings, rulesets, protections o secrets.
- Crear issues.
- Cambiar de modelo o perfil: tu sesión ya está en `workflow-codex6` (GPT 6.2 Sol orquestando).
- No uses modo `-p` de gs: el push se hace desde esta shell.

## Alcance, en rondas chicas, una PR por grupo coherente

**Antes de implementar cada ítem, verificá en `origin/master` que el bug sigue existiendo. Si ya está arreglado, saltalo y anotalo en el resultado.**

### Ronda 1 — Auth (semáforo ROJO)
1. El JWT de acceso sigue válido 30 min después del logout (`ACCESS_TOKEN_TTL_SECONDS = 30*60`, y `logout()` no incrementa `tokenVersion`). Hacé que el logout invalide el acceso **de esa sesión** sin cerrar las otras sesiones del usuario, si es factible (por ejemplo, claim de sesión/familia en el JWT + chequeo de que la familia siga viva, o denylist con TTL). Si no es factible sin un costo desproporcionado, no lo fuerces: dejá en la PR un diseño propuesto con tradeoffs.
2. Orgs PAST_DUE/SUSPENDED bloquean el cambio de contraseña: revisá los guards y corregí para que el cambio de contraseña no quede bloqueado por el estado de la suscripción.
3. El cliente marca el logout como hecho aunque la llamada al servidor falle.
4. Al recargar, el selector de organización difiere de la org que usa la API.
5. Las ventas pausadas no se limpian al hacer logout (`usePausedSales`, `clearAllPausedSales`).

### Ronda 2 — Ventas/stock (semáforo ROJO si toca montos; si no, según riesgo real)
6. El chequeo de stock del POS ignora las reservas.
7. Los precios quedan congelados en el carrito.
8. Reanudar una venta pausada pisa el carrito actual.
9. Se permiten ventas de $0.
10. Deriva de 1 centavo en la financiación y en el IVA.

### Ronda 3 — Reportes/dashboard (issue #124)
11. Caché de reportes/dashboard (ver issue #124 y los informes).

Si una ronda tiene varios ítems independientes y grandes, separalos en PRs distintas. No mezcles auth con ventas.

## Cada PR necesita
- Tests de regresión que fallen sin el arreglo.
- Tests de backend y frontend en verde, lint en verde, CI de GitHub en verde (esperalo; si falla, arreglalo sin force push).
- Cuerpo en **español**, con el semáforo (`semaforo:rojo` / amarillo / verde) y la etiqueta correspondiente si el repo la usa. Auth y dinero = ROJO.
- Push desde esta shell.

Si un paso se bloquea, reintentá como máximo 2 veces. A la tercera, pará y dejá la pregunta exacta en el resultado (no inventes un bypass).

## Reporte
Después de **cada** PR con CI verde, actualizá (append) `/home/meper/Projects/MeperPOS-worktrees/_briefs/medios-resultado.md` con: URL de la PR, rama, hash, CI, semáforo, tests ejecutados y sus conteos, resumen corto del arreglo, y lo que quede abierto. Al final agregá la lista de bugs saltados por estar ya arreglados y lo pendiente. Kiroi lo lee sin re-auditar.
