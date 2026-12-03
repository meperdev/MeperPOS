# MeperPOS — dos PRs chicas para los 2 bugs graves de sesión

Santiago aprobó (1 dic 2026, America/Bogota) que implementes estos dos arreglos. Trabajás como agente de código en este worktree. Kiroi no escribe código; vos sí.

## Contexto y límites

- Worktree: `/home/meper/Projects/MeperPOS-worktrees/graves-sesion`
- Base: `origin/master` en `ecb1945` (incluye hasta #418). HEAD está detached; creá una rama nueva por cada PR.
- Repo: `meperdev/MeperPOS`
- Informe de referencia (solo lectura): `/home/meper/Projects/MeperPOS-worktrees/depuracion-auth-informe.md` (hallazgos 1 y 2) e issue #112.
- Código principal: `backend/src/auth/auth.service.ts` (`REFRESH_REUSE_GRACE_MS` de 60s, `rotateActiveRow`, `generateTokenPair`).

**Prohibido:**
- Tocar el checkout principal `/home/meper/Projects/MeperPOS` (tiene cambios sin commitear; no trabajes ahí).
- Postgres de desarrollo en el puerto 5432. El Supabase local en 54322 sí se puede usar.
- Merge, auto-merge, force push, cambios de settings, rulesets, protections o secrets.
- Crear issues.
- `--model` u overrides de modelo: si tu sesión ya está en el perfil `workflow-codex6` (orquestador GPT 6.2 Sol), no lo cambies.

## Objetivo: dos PRs separadas y chicas

Hacé **dos PRs independientes**, cada una en su propia rama. Podés hacerlas en secuencia en este worktree (terminá, pusheá y abrí la primera; después ramificá de nuevo desde `origin/master` para la segunda). No las mezcles en un solo PR ni en una sola rama.

Cuerpos de PR **en español**, con semáforo **ROJO** (revisión humana, auth/sesión). Cada PR necesita tests de regresión del caso de carrera / cross-org, tests de backend en verde, lint en verde y CI en verde. El push hacelo desde esta shell (no uses modo `-p` de gs: en ese modo no se puede pushear).

No fusiones nada. No habilites auto-merge. No force push.

### PR 1 — Acotar la gracia de refresh a la misma sesión/familia y organización

`REFRESH_REUSE_GRACE_MS` (60s) en `backend/src/auth/auth.service.ts` busca el token de reemplazo solo por `userId`. Eso puede reactivar una pestaña vieja con la organización de **otra** sesión.

Arreglo: la gracia tiene que quedar atada a la **misma sesión/familia** y a la **misma organización**, para que una pestaña vieja no reviva con la org de otra sesión.

Conservá la lógica existente de `revocationCause`: los tokens revocados por logout **no** se pueden reutilizar.

Tests de regresión: caso cross-org / cross-sesión (una pestaña con un refresh viejo de otra sesión no debe obtener la org de la sesión nueva).

### PR 2 — Hacer atómica la rotación con el logout

`rotateActiveRow` no es atómico con el logout: marca el refresh como rotado y después `generateTokenPair` crea el nuevo en una operación aparte. Un logout concurrente puede dejar un token vivo después del logout, o dos sesiones activas.

Arreglo: hacé rotación + creación atómicas (transacción y/o update condicional) y garantizá que **el logout gana**. Una rotación cuya revocación ya se confirmó no debe emitir credenciales nuevas, y dos refresh simultáneos del mismo token no deben dejar dos reemplazos activos.

Tests de regresión para esa carrera (logout vs rotación, y doble refresh).

## Cómo trabajar

1. Leé el informe y el código actual antes de editar.
2. Implementá la PR 1, tests, lint, commit, push, abrí el PR.
3. Volvé a `origin/master` (o un worktree/rama nueva desde `origin/master`) e implementá la PR 2 igual.
4. Esperá el CI de ambas y, si algo falla, arreglalo (sin force push).
5. Al terminar, reportá: URLs de las PRs, hash de cada rama, resumen de tests, estado del CI, descripción corta de cada arreglo, y lo que quede abierto.

Si un paso se bloquea, reintentá como máximo 2 veces. A la tercera, pará y dejá la pregunta exacta en el reporte (no inventes un bypass).

Cuando termines, escribí también un archivo de estado en `/home/meper/Projects/MeperPOS-worktrees/_briefs/graves-sesion-resultado.md` con esos mismos datos, para que Kiroi pueda leerlo sin re-auditar todo.
