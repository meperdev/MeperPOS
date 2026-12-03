# Auditoría de solo lectura — Módulo 2: autenticación, sesión, CSRF y permisos

**Resultado: 2 hallazgos serios y 4 medios.** No encontré evidencia de acceso a una organización de la que el usuario no sea miembro. Sí hay fallas que rompen la separación entre sesiones del mismo usuario y permiten que una sesión siga vigente después de cerrar sesión.

Revisé el código visible en el worktree indicado. No verifiqué independientemente que `HEAD` fuera `dc2dc76`. No ejecuté pruebas ni toqué archivos, configuración, Postgres ni el checkout principal. En cada hallazgo, **Cómo se reproduce** describe una prueba de regresión propuesta, no ejecutada.

## Hallazgos serios

### 1. La gracia de refresh puede reactivar una sesión anterior y cambiarle la organización

- **Severidad:** seria.
- **Causa raíz:** para un refresh token marcado como `rotated`, el servicio busca el token activo más reciente del **usuario**, no el sucesor de esa **sesión**. Los 60 segundos se miden sobre la creación del reemplazo, no sobre la revocación del token presentado. La rama tampoco comprueba el vencimiento del token presentado ni exige que ambas filas pertenezcan a la misma organización.
- **Archivo:línea:** `backend/src/auth/auth.service.ts:307-340` (gracia y expiración), `backend/src/auth/auth.service.ts:382-397` (organización tomada del reemplazo), `backend/prisma/schema.prisma:420-434` (sin vínculo entre generaciones). `backend/src/auth/auth.constants.ts:15-24` describe la gracia para pestañas que comparten sesión; `backend/src/auth/auth.refresh.int.spec.ts:185-202` cubre ese caso, no sesiones independientes.
- **Cómo se reproduce:** en una prueba de integración aislada, verificá que un token de prueba rotado fuera de la ventana siga rechazado aunque exista una sesión reciente independiente del mismo usuario. En el caso multi-org, verificá que un refresh nunca emita credenciales para una organización distinta de la asociada al token presentado. El código actual no garantiza ninguna de las dos condiciones.
- **Qué rompe en producción:** una credencial anterior puede recuperar vigencia a partir de actividad de otra sesión. Para un usuario multi-org, la sesión resultante puede quedar ligada a otra de sus organizaciones. No salta el control de membresía, pero rompe el aislamiento entre sesiones y organizaciones.
- **Arreglo propuesto:** acotar la gracia a un sucesor de la misma sesión y organización; medirla desde la rotación del token presentado y comprobar también su expiración. Si no se puede acreditar esa relación, rechazar el refresh.

### 2. Una rotación concurrente puede sobrevivir al cierre de sesión

- **Severidad:** seria.
- **Causa raíz:** refresh lee la fila y después la actualiza por ID, sin exigir que siga activa. La revocación de la fila y la creación del reemplazo no son atómicas. Una rotación en curso puede pisar una revocación con la causa `rotated` y emitir un reemplazo; dos rotaciones concurrentes también pueden emitir dos reemplazos activos.
- **Archivo:línea:** `backend/src/auth/auth.service.ts:298-318` (lectura), `backend/src/auth/auth.service.ts:413-418` (actualización y emisión), `backend/src/auth/auth.service.ts:436-438` (logout). `backend/src/auth/auth.refresh.int.spec.ts:205-227` verifica logout y refresh de forma secuencial.
- **Cómo se reproduce:** en una prueba con concurrencia controlada, verificá que una rotación cuya revocación ya se confirmó no emita credenciales nuevas, y que dos refresh simultáneos del mismo token no dejen dos reemplazos activos.
- **Qué rompe en producción:** con dos pestañas o un refresh en segundo plano, el cierre de sesión puede completarse mientras queda una credencial todavía renovable.
- **Arreglo propuesto:** reclamar la fila con una actualización condicional (`revokedAt: null`) y crear el reemplazo en la misma transacción. Hacer que logout invalide la sesión lógica, también si la rotación acaba de reemplazar su token.

## Hallazgos medios

### 3. La interfaz da por cerrado el logout aunque el servidor no haya limpiado las cookies

- **Severidad:** media.
- **Causa raíz:** el controlador limpia las cookies después de revocar el refresh token. Si la revocación falla, no llega a limpiarlas. El cliente descarta el error y borra su estado local igual.
- **Archivo:línea:** `backend/src/auth/auth.controller.ts:264-266`, `frontend/src/contexts/AuthContext.tsx:276-288` (logout), `frontend/src/contexts/AuthContext.tsx:103-111` (restauración). `backend/src/auth/auth.controller.spec.ts:374` y `:398` cubren el camino exitoso.
- **Cómo se reproduce:** simulá un fallo de persistencia durante el logout. Verificá que la respuesta intente borrar las tres cookies y que el cliente no presente la revocación como confirmada si falló.
- **Qué rompe en producción:** el usuario ve que salió, pero al recargar, si el refresh siguió válido y el servidor vuelve a estar disponible, la aplicación puede restaurar la sesión sin pedir credenciales.
- **Arreglo propuesto:** emitir el borrado de cookies aun si falla la revocación y conservar un resultado de error distinguible. Si el navegador no recibió respuesta, mostrar que no se pudo confirmar el cierre.

### 4. Un JWT de acceso ya emitido sigue válido tras un logout exitoso

- **Severidad:** media.
- **Causa raíz:** el logout revoca el refresh token presentado, pero el JWT de acceso no está vinculado a una sesión revocable. La estrategia comprueba la versión del usuario; el logout ordinario no la cambia.
- **Archivo:línea:** `backend/src/auth/auth.service.ts:230-238` (claims y expiración), `backend/src/auth/auth.service.ts:426-445` (logout frente a revocación global), `backend/src/auth/jwt.strategy.ts:32-41` (validación), `backend/src/auth/auth.constants.ts:11` (TTL de 30 minutos).
- **Cómo se reproduce:** en un entorno aislado, verificá que un JWT de prueba de la sesión cerrada deje de autorizar operaciones después de un logout exitoso, aunque todavía no haya vencido.
- **Qué rompe en producción:** una credencial de acceso ya emitida conserva autorización hasta su vencimiento, como máximo 30 minutos desde su emisión. Esto no significa que el refresh explícitamente revocado pueda renovarla.
- **Arreglo propuesto:** vincular el JWT a un identificador de sesión y comprobar que esa sesión siga activa. No usar un incremento global de `tokenVersion` para cerrar una sola sesión.

### 5. Al recargar, el selector muestra una organización distinta de la que usa la API

- **Severidad:** media.
- **Causa raíz:** `GET /auth/profile` pasa solo el ID del usuario al servicio, que elige la primera membresía por antigüedad. El JWT y la API siguen usando la organización de la sesión. Al restaurar, el frontend reemplaza su identidad visible con el perfil.
- **Archivo:línea:** `backend/src/auth/auth.controller.ts:153-157`, `backend/src/auth/auth.service.ts:476-494`, `backend/src/auth/jwt.strategy.ts:66-70`, `frontend/src/contexts/AuthContext.tsx:110-111`, `frontend/src/components/layout/Sidebar.tsx:530` y `:605`, `frontend/src/components/auth/OrganizationSwitcher.tsx:183` y `:248`.
- **Cómo se reproduce:** con un usuario de prueba que tenga dos organizaciones, verificá que al recargar una sesión ligada a la segunda, el perfil, la fila marcada como actual y la autorización de la API sigan apuntando a la segunda.
- **Qué rompe en producción:** el selector puede marcar y deshabilitar la fila equivocada. El usuario puede operar creyendo que está en una organización cuando el servidor está aplicando los permisos de otra. El servidor no concede membresías adicionales.
- **Arreglo propuesto:** construir el perfil a partir de la membresía de la organización autenticada por el guard, no de la primera membresía del usuario.

### 6. El estado de la organización bloquea el cambio de contraseña y el cambio a otra organización

- **Severidad:** media.
- **Causa raíz:** el interceptor global aplica el guard de estado de organización a toda petición HTTP. Si la organización actual está `PAST_DUE` o `SUSPENDED`, el guard solo permite `GET` y `HEAD`; no distingue escrituras del negocio de acciones de cuenta y sesión.
- **Archivo:línea:** `backend/src/app.module.ts:105-106`, `backend/src/common/interceptors/organization-status.interceptor.ts:26-30`, `backend/src/common/guards/organization-status.guard.ts:19-31`, `backend/src/auth/auth.controller.ts:162`, `:174` y `:273`. El cliente ofrece el cambio y muestra el error del servidor: `frontend/src/components/auth/OrganizationSwitcher.tsx:176-186`, `frontend/src/contexts/AuthContext.tsx:263-269`.
- **Cómo se reproduce:** con una sesión de prueba en una organización restringida y una membresía activa en otra, verificá que se pueda cambiar la contraseña y elegir la organización sana, pero que las escrituras del negocio sigan bloqueadas.
- **Qué rompe en producción:** el usuario no puede gestionar su contraseña ni salir de la organización restringida desde el selector. Para entrar a la otra organización tiene que cerrar sesión y volver a autenticarse.
- **Arreglo propuesto:** exceptuar mediante metadata explícita las rutas de cuenta y sesión que no escriben en la organización, sin quitarles JWT, CSRF ni la comprobación de membresía de destino. No exceptuar todo `/api/auth/*` por prefijo.

## Descartados

- **#387 — guard de organización:** confirmé que la regla ESLint está registrada como error y que reconoce el guard a nivel de controlador (`backend/eslint.config.mjs:50-56`, `backend/eslint-plugin-meperpos/rules/require-organization-guard.mjs:70-95`). No identifiqué una ruta activa del alcance que pierda el límite de organización por ese patrón.
- **#392 — TTL de CSRF:** las cookies de CSRF y refresh usan el mismo `REFRESH_TTL_MS`; hay cobertura de serialización real y de reinicio de sesión (`backend/src/auth/cookies.helper.ts:92` y `:103`, `backend/src/auth/cookies.express.spec.ts:16-52`, `e2e/tests/session-restart.spec.ts:7-8`). No reabriría el arreglo.
- **#397 — orígenes de producción y PWA:** el guard de pre-auth usa la allowlist y el arranque avisa si faltan los orígenes requeridos (`backend/src/common/guards/cookie-csrf.guard.ts:113-122`, `backend/src/config/allowed-origins.ts:58-85`, `backend/src/main.ts:14`). No validé el entorno desplegado; no cuento una configuración hipotética como defecto.
- **Fuga de refresh token en respuestas:** el controlador lo quita del cuerpo en login, selección inicial, refresh, cambio de contraseña y cambio de organización (`backend/src/auth/auth.controller.ts:80-88`, `:119`, `:139`, `:212`, `:243`, `:293`). El logout no devuelve credenciales.
- **Cambio de organización que invalida otras sesiones:** está documentado y fijado por prueba (`docs/sdd/project-baseline.md:351`, `backend/src/auth/auth.service.spec.ts:592-630`). No lo cuento como regresión.
- **Roles y separación de tokens:** no encontré un flujo actual de baja de `SUPER_ADMIN` que confirme que la confianza en el claim deje privilegios residuales (`backend/src/auth/jwt.strategy.ts:47-55`). El remapeo `OWNER` a `ADMIN` no tiene un control exclusivamente `OWNER` afectado que haya podido confirmar. El token pre-auth no supera la comprobación de `tokenVersion` del JWT de acceso (`backend/src/auth/jwt.strategy.ts:40-41`).

## Resumen

- **2 serios:** la gracia de refresh mezcla sesiones independientes y una rotación concurrente puede sobrevivir al logout.
- **4 medios:** logout fallido no visible, JWT vigente tras logout, organización incorrecta en pantalla y bloqueo de acciones de cuenta.
- No encontré acceso a organizaciones ajenas ni fuga del refresh token en las respuestas revisadas.
- Los hallazgos son estáticos; las pruebas propuestas quedan para los PRs.

## PRs chicos propuestos, en orden

1. **Seria — Acotar la gracia de refresh** al sucesor de la misma sesión y organización, con vencimiento desde la rotación original.
2. **Seria — Hacer atómica la rotación** y cubrir su concurrencia con logout.
3. **Media — Hacer visible el fallo de logout** y limpiar las cookies cuando el servidor pueda responder.
4. **Media — Invalidar el JWT por sesión** al cerrar sesión, sin desconectar otros dispositivos. Reutilizar el identificador de sesión de los dos primeros PRs.
5. **Media — Alinear `/auth/profile` y el selector** con la organización autenticada.
6. **Media — Separar las acciones de cuenta** del bloqueo de escrituras de la organización.

FIN INFORME MODULO 2
