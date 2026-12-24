# Alertas y notificaciones de stock bajo

Este documento cubre el feed que alimenta la campanita de la aplicación (y la
página «Notificaciones»), sus marcas de leído, el historial de avisos y el aviso
que sale de la aplicación por WhatsApp.

## 1. El feed (`GET /api/alerts`)

La campanita ya no calcula nada. El backend arma la lista y la entrega completa:

```json
[
  {
    "id": "stock:low",
    "category": "stock",
    "severity": "warning",
    "title": "Stock bajo",
    "detail": "Café molido 500 g, Suavizante 3 L y 1 más",
    "href": "/inventory?filter=lowStock",
    "revision": "9f2c1a3b7d4e5f60",
    "members": ["p1", "p2", "p3"],
    "unread": true
  }
]
```

- **`id`** identifica la condición, no el evento. `stock:low` agrupa todos los
  productos bajos en una sola fila.
- **`revision`** es la huella de los hechos detrás de la alerta. Cambia cuando
  cambia el conjunto de productos bajos, los contadores del plan, los préstamos
  vencidos o la fecha de la prueba. En stock cuenta solo **qué** productos están
  bajos: vender una unidad más de uno que ya lo está no la cambia.
- **`members`** (solo en stock bajo) son los ids de los productos del conjunto.
  El detalle los nombra: hasta dos y «y N más». Si hay agotados, nombra solo esos
  y cuenta el resto: «N más con stock bajo».
- **Visibilidad**: la decide el servidor. `ADMIN` ve
  facturación, límites, stock, préstamos y tareas; `INVENTORY_USER` ve stock,
  préstamos y tareas; `CASHIER` ve préstamos y tareas. Un rol sin permiso no
  recibe la categoría, aunque la pida.
- **Degradación por fuente**: si una consulta falla (por ejemplo, un timeout en
  préstamos), se pierde solo esa categoría; las demás se siguen sirviendo. Cada
  fallo queda en el log como `alerts_signal_failed` con el nombre de la fuente y
  el tipo de error, nunca con datos del tenant. La respuesta nombra las
  categorías que no se pudieron leer en el encabezado
  `X-Alerts-Unavailable` (por ejemplo `loans,tasks`), que solo se envía si algo
  falló. El cuerpo sigue siendo el mismo arreglo.

### Las marcas de leído

Viven en el servidor (`AlertReadMark`), una por usuario, organización y aviso:
la `revision` leída y, en stock bajo, los `members` leídos. El feed responde
cada aviso con `unread`. No se guarda ninguna marca en el navegador.

`POST /api/alerts/read` recibe lo que la persona vio, no «todo hasta ahora», así
que algo que apareció entretanto sigue sin leer:

```json
{ "notices": [{ "id": "stock:low", "revision": "9f2c1a3b7d4e5f60", "members": ["p1"] }] }
```

- Responde 204. El usuario y la organización salen del token; un aviso de una
  categoría que el rol no ve se ignora.
- `id` es del conjunto cerrado del feed, `revision` y cada miembro tienen hasta
  64 caracteres, hasta 2000 miembros y hasta un aviso por id posible; lo demás
  responde 400 sin guardar nada. Un conjunto mayor se envía sin miembros y su
  marca se compara por la revisión: ahí, reponer un producto vuelve a avisar.
- Funciona también con la organización `PAST_DUE` o `SUSPENDED`: es el estado de
  lectura de la persona, no un dato de la organización.

Una notificación está **sin leer** cuando su `revision` no coincide con la
guardada. El stock bajo, que trae `members`, está sin leer solo cuando entra un
producto que no estaba en el conjunto leído: reponer uno no suena, y la marca
olvida al repuesto, así que si vuelve a bajar es noticia. Abrir el panel no
marca nada: se marca al abrir el aviso o con «Marcar todas como leídas». Las
leídas siguen en la lista mientras exista su causa, después de las no leídas.

Cuando el aviso deja de existir, su marca se borra: si el problema vuelve, suena
otra vez aunque tenga la misma `revision`. Lo hacen el feed, al responder, y la
revisión del historial, cada 5 minutos, así que no hace falta que la persona
haya preguntado entretanto. Si su categoría no se pudo leer
(`X-Alerts-Unavailable`), la marca se conserva, y el panel dice qué parte no se
pudo revisar en lugar de «Todo en orden».

Si las marcas no se pueden leer, el feed sirve los avisos sin `unread` y la
campanita no afirma ni «leído» ni «sin leer». Si no se pueden guardar, el clic se
deshace y sale un mensaje.

Al pulsar, el cambio se ve de inmediato; las otras pestañas del navegador vuelven
a preguntar enseguida (señal `meperpos:alerts-read-signal`, que no lleva ninguna
marca) y los otros dispositivos en su siguiente pregunta.

### Cuándo se vuelve a pedir

Cada 60 segundos, al volver a la pestaña, al abrir el panel o la página, y
después de cualquier cambio guardado en la aplicación (un solo punto:
`QueryProvider`). Lo que está en pantalla se mantiene mientras llega la
respuesta.

Cada aviso enlaza solo si el rol puede entrar a su destino; si no puede, al
pulsarlo queda leído.

## 2. El aviso por WhatsApp

### Qué dispara

Un **episodio** por producto (`ProductStockAlert`):

- el producto entra al conjunto bajo (`stock <= minStock`, producto activo con
  inventario manejado) → se abre un episodio y se notifica;
- el producto se recupera → el episodio se resuelve;
- vuelve a bajar → se abre el episodio siguiente y se notifica de nuevo.

El barrido corre cada 5 minutos (`StockAlertsScheduler`) y una vez al arrancar el
proceso, así que un reinicio no pierde un cruce. Es de un solo vuelo: si un tick
llega mientras el anterior sigue corriendo, se omite con
`stock_alert_scan/skipped_overlap` en vez de apilar otro barrido. El barrido de arranque **no
bloquea el listen**: se lanza en segundo plano, porque una sesión de WhatsApp
lenta o caída no puede retrasar el arranque del servicio. Es idempotente:
repetirlo no duplica episodios ni mensajes.

### A quién le llega

Al **primer teléfono verificado** (`WhatsAppIdentity` en estado `VERIFIED`) cuyo
usuario sea `ADMIN` de esa misma organización, ordenado por fecha de
verificación. Es la misma política que usa el reporte diario: el stock de una
organización nunca viaja al administrador de otra.

Si no hay teléfono verificado, el episodio queda `SKIPPED` con
`notificationFailure = 'no_recipient'`. La alerta sigue visible en la campanita.

### Cómo sale

Por la sesión central `INTELLIGENCE` del proveedor WAHA, con el puerto
`WHATSAPP_TEXT_SENDER` que ya usa la respuesta administrativa. Requiere la misma
configuración que el resto del canal:

```
WAHA_BASE_URL=...
WAHA_API_KEY=...
WAHA_WEBHOOK_URL=...
```

El mensaje es texto plano, sin enlaces, y lista hasta 10 productos; si hay más,
resume el resto (`… y N productos más`). El nombre y el SKU se normalizan antes de
renderizar: los caracteres de control (incluidos saltos de línea) se colapsan y el
texto se trunca, así que un nombre de catálogo no puede fabricar renglones ni
colar un enlace.

### Garantías

- **Como máximo un intento por episodio.** La fila se reclama
  (`PENDING → SENDING`) antes de llamar al proveedor. Un segundo barrido no
  encuentra nada que reclamar.
- **Sin reintentos automáticos.** Un fallo queda `FAILED` con un código fijo
  (`provider_rejected`, `send_failed`); un `SENDING` que quedó colgado por una
  caída no se reintenta. Reintentar es una decisión manual.
- **Nada del proveedor se guarda ni se registra**: ni el cuerpo de la respuesta,
  ni la URL, ni el teléfono, ni el texto. Los logs llevan solo el resultado y el
  motivo.

### Apagarlo

`STOCK_ALERTS_ENABLED=false` desactiva el barrido y el aviso. El feed sigue
funcionando. Es la variable que usan las suites end-to-end para no tocar al
proveedor.

## 3. Historial de avisos

Cada ítem detrás de la campanita deja un registro (`AlertRecord`), desde que
apareció hasta que se resolvió:

| Categoría | Ítem | Texto del registro |
| --- | --- | --- |
| `stock` | un producto bajo o agotado | nombre del producto; «Quedó con stock bajo.» o «Quedó agotado.» |
| `loans` | un préstamo vencido | «Préstamo vencido»; la fecha en que vencía |
| `tasks` | una tarea vencida | «Tarea vencida» |
| `billing` | suspensión, vencimiento o prueba | el estado |
| `limits` | un límite del plan, por tipo | «Límite de … del plan»; el uso con que apareció |

El texto no lleva datos de clientes ni el título de la tarea. El mismo ítem que
vuelve abre un registro nuevo y el anterior no se reescribe.

`AlertRecordsScheduler` revisa todas las organizaciones activas cada 5 minutos
(el tiempo solo basta para vencer un préstamo), con las mismas consultas del
feed. Es de un solo vuelo por proceso y, con dos procesos, la base de datos
admite un solo registro abierto por ítem (índice único parcial). Una fuente que
no se pudo leer no cierra registros; una organización que falla queda en el log
(`alert_history_organization_failed`) y no detiene a las demás.
`STOCK_ALERTS_ENABLED` no la apaga: no llama a ningún proveedor.

El historial empieza vacío: `AlertHistoryState` guarda desde cuándo se registra
cada organización, y la página lo dice.

`GET /api/alerts/history?page=1&limit=20&category=loans` devuelve lo más reciente
primero, con `meta.since` (nulo antes de la primera revisión). Roles: `ADMIN` e
`INVENTORY_USER`, y cada uno solo las categorías que ve en la campanita.

**Crecimiento.** No hay retención: los registros no se borran salvo con su
organización. Crece una fila por aparición de un ítem, no por revisión. Un
negocio con 30 apariciones al día suma unas 11.000 filas al año. Las marcas de
leído no crecen con el tiempo: como mucho 21 filas por usuario y organización.

## 4. Historial de avisos de WhatsApp

Cada transición de un episodio queda como una fila inmutable en
`ProductStockAlertEvent`: `OPENED`, `RESOLVED`, `NOTIFIED`, `FAILED` y `SKIPPED`.
La tabla actual (`ProductStockAlert`) guarda el estado corriente; el historial no
se sobrescribe cuando el producto vuelve a cruzar su mínimo, así que cada
episodio conserva su apertura, su resolución y el resultado de su aviso.

`GET /api/alerts/notifications?page=1&limit=20&kind=FAILED` devuelve la página más
reciente primero:

```json
{
  "data": [
    {
      "id": "evt_1",
      "product": { "id": "p1", "name": "Café molido 500 g", "sku": "BEB-003" },
      "episode": 2,
      "kind": "NOTIFIED",
      "failureReason": null,
      "createdAt": "2026-11-15T10:00:00.000Z"
    }
  ],
  "meta": { "total": 1, "page": 1, "limit": 20, "totalPages": 1 }
}
```

- Roles: `ADMIN` e `INVENTORY_USER`, los mismos que ya ven alertas
  de stock. El tenant sale del token.
- `limit` se acota a 100 y `page` a un mínimo de 1; un `kind` fuera del conjunto
  cerrado responde 400.

En la aplicación, `/alerts` es la página «Notificaciones» (enlace «Ver todas»
en la campanita): «Ahora», con los mismos avisos y marcas de la campanita, y
debajo dos vistas, «Historial», con filtro por tipo, y «Avisos de WhatsApp», con
estos eventos y filtro por estado. Ambas agrupan por día de Bogotá y paginan en
el servidor.

## 5. Operación

| Síntoma | Causa probable | Qué mirar |
| --- | --- | --- |
| La campanita dice «Todo en orden» | el rol no ve ninguna categoría, o el usuario no tiene organización | rol y membresía en `OrganizationUser` |
| El mensaje no llegó | `SKIPPED` / `no_recipient` | `ProductStockAlert.notificationStatus` y `notificationFailure` |
| El mensaje falló | `FAILED` / `provider_rejected` | sesión WAHA `INTELLIGENCE` conectada y credenciales |
| Llegó dos veces por el mismo producto | no debería: un episodio, un envío | `episode` y `notificationAttempts` de la fila |
| El historial no muestra un aviso que sí está en la campanita | todavía no pasó la revisión de 5 minutos | log `alert_history_scan` |
| No sé si el aviso salió | consultá `/alerts`, «Avisos de WhatsApp» | historial por episodio y estado (`NOTIFIED`, `FAILED`, `SKIPPED`) |

## 6. Lo que no está implementado

- **Email y push**: no existe transporte en el repositorio. Agregar uno implica
  dependencia nueva (SMTP o web-push), credenciales y suscripciones por
  dispositivo. No es parte de este cambio.
- **Preferencias por organización**: hoy el aviso va siempre al administrador
  verificado; no hay interruptor por usuario ni horario silencioso.
