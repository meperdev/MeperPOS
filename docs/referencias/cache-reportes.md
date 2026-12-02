# Frescura de reportes y dashboard

La caché del dashboard y del informe económico vive en cada proceso del backend. La clave incluye la organización y el período; la del dashboard incluye la sede cuando se pide. Las consultas de reportes que no usan estas claves, como flujo de caja y ventas por día, no leen esta caché.

| Cambio | Dashboard | Informe económico |
| --- | --- | --- |
| Venta directa registrada, cancelación o cierre forzado | Invalida todos los períodos y sedes de la organización | Invalida todos los períodos de la organización |
| Gasto creado, editado, duplicado o eliminado | Sin dependencia | Invalida todos los períodos de la organización |
| Catálogo, stock fuera de la venta directa, clientes, taxonomía de gastos, venta financiada o gastos de nómina | TTL cuando corresponda | TTL cuando corresponda |

La invalidación ocurre **después de confirmar la transacción** y solo en el proceso que hizo el cambio. Un cálculo iniciado antes de invalidar puede responder a quien lo inició, pero no vuelve a llenar la caché. Leer una clave no prolonga su vida.

Las demás instancias no reciben esa invalidación. Cada resultado guardado vence en cinco minutos desde que se guarda; en ese intervalo, dos instancias pueden responder con cifras diferentes. La tabla describe solo la política de caché, no una garantía de que un dato leído antes de un cambio ya incluya ese cambio. Esta política no modifica los rangos de los reportes ni sus cálculos.
