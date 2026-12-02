# Frescura de reportes y dashboard

La caché del dashboard y del informe económico vive en cada proceso del backend. La clave incluye la organización y el período; la del dashboard incluye la sede cuando se pide. Las consultas de reportes que no usan estas claves, como flujo de caja y ventas por día, no leen esta caché.

| Cambio | Dashboard | Informe económico |
| --- | --- | --- |
| Venta directa registrada, cancelación o cierre forzado | Invalida todos los períodos y sedes de la organización | Invalida todos los períodos de la organización |
| Gasto creado, editado, duplicado o eliminado | Sin dependencia | Invalida todos los períodos de la organización |
| Catálogo, stock fuera de la venta directa, clientes, taxonomía de gastos, venta financiada o gastos de nómina | TTL cuando corresponda | TTL cuando corresponda |

La invalidación ocurre **después de confirmar la transacción** y solo en el proceso que hizo el cambio. Un cálculo iniciado antes de invalidar puede responder a quien lo inició, pero no vuelve a llenar la caché. Leer una clave no prolonga su vida.

Las demás instancias no reciben esa invalidación. Cada resultado guardado vence en cinco minutos desde que se guarda; en ese intervalo, dos instancias pueden responder con cifras diferentes. La tabla describe solo la política de caché, no una garantía de que un dato leído antes de un cambio ya incluya ese cambio.

## Rangos y costo

Un rango explícito no puede superar **366 días**, contando el inicio y el fin. Si supera el límite, el servidor responde `400` y no recorta los resultados. Para días completos, usá fechas `YYYY-MM-DD` en la zona `America/Bogota`. El límite también se aplica a los períodos de comparación y a la exportación económica. Si solo indicás el inicio de una comparación, el fin es hoy; si solo indicás el fin, se mantienen los 30 días de comparación. Los totales que no solicitan un rango explícito conservan su comportamiento histórico.

Una prueba automatizada pide un año bisiesto al informe económico y verifica dos consultas de ventas y dos de gastos, acotadas por organización y período. No depende de un umbral de milisegundos. El límite es de fechas, no de cantidad de filas: dos organizaciones con el mismo rango pueden generar costos distintos.

Como referencia de escala, en PostgreSQL de prueba se amplió el fixture `reports-golden` a 43.804 ventas y 87.605 líneas y se revirtió la transacción. Un `EXPLAIN (ANALYZE, BUFFERS)` sobre el filtro de ventas del informe económico (creación, cancelación o devolución dentro del período) unido a sus líneas obtuvo 87.605 filas para 365 días (47,9 ms) y 7.200 para 30 días (24,0 ms). No es tiempo de respuesta de la API ni una métrica de producción.
