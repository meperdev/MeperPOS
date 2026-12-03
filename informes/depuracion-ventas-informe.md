# Auditoría de Ventas y POS — módulo 1

**Resultado: 5 hallazgos de severidad alta, 7 media y ninguno crítico confirmado.** La pista de cantidades decimales se confirmó: **Prisma trunca la cantidad al persistirla, pero Ventas calcula el importe con la fracción**. No es solo un error de validación.

La auditoría fue de solo lectura. Los pasos de reproducción se deducen del código y de los tests existentes; no ejecuté ventas, anulaciones ni tests. Para resolver el caso decimal, contrasté el código del motor de Prisma fijado por el proyecto y el de su conversión numérica.

## Severidad alta

### 1. Una venta decimal puede cobrar 1,5 unidades y descontar solo 1

- **Causa raíz:** `SaleItemDto.quantity` acepta números desde 1 sin exigir que sean enteros. El endpoint entrega esa cantidad al servicio, que la usa para calcular el importe y la pasa sin cambios a Prisma. El motor fijado convierte `Float` a `Int` mediante `to_i64()`, que quita la parte fraccionaria. Esto alcanza tanto a la línea como al descuento de stock y al movimiento. El control normal del POS usa `parseInt`, así que el caso no se genera escribiendo `1.5` en el stepper.
- **Archivo:línea:** `backend/src/sales/dto/sales.dto.ts:23–27`; `backend/src/sales/sales.controller.ts:43–55`; `backend/src/sales/sale-pricing.ts:89–115`; `backend/src/sales/sales.service.ts:459–463,505–554`; `backend/prisma/schema.prisma:498–499,537,658`; `frontend/src/components/ui/Stepper.tsx:44–50`. Conversión: [`parser.rs:435–445` del motor fijado](https://github.com/prisma/prisma-engines/blob/c2990dca591cba766e3b7ef5d9e8a84796e47ab7/query-engine/core/src/query_document/parser.rs#L435-L445) y `bigdecimal 0.3.1`, `src/lib.rs:190–208,1806–1811`.
- **Cómo se reproduce:** en una organización sin facturación electrónica activa, registrar por `POST /api/sales` una línea de `1.5` para un producto de $10.000, sin IVA ni descuento, con stock suficiente y un pago de $15.000. Con `2.7` se obtiene el mismo tipo de descuadre.
- **Qué rompe:** para `1.5`, el camino de escritura cobra $15.000, registra **1 unidad** y descuenta **1 del stock**. Con facturación electrónica activa, la validación posterior de la línea fiscal rechaza la cantidad original dentro de la transacción y revierte la venta, en lugar de rechazarla al entrar (`backend/src/sales/sales.service.ts:616–651`; `backend/src/electronic-invoicing/fiscal-emission.ts:56–71`; `backend/src/electronic-invoicing/fiscal-snapshot.ts:154–158`).
- **Arreglo propuesto:** exigir `@IsInt()`, mínimo 1 y máximo del `Int` de Prisma en el DTO; aplicar el mismo límite antes de calcular precios si el servicio tiene llamadores directos. Cubrir `1.5` y `2.7` con una prueba del endpoint que compruebe que no se crea venta, pago ni movimiento y que el stock no cambia.

### 2. Reintentar tras perder la respuesta registra otra venta

- **Causa raíz:** el backend deduplica si recibe `requestKey`, pero el checkout normal del POS no la envía. Ante un error de red, conserva el carrito y permite volver a confirmar sin distinguir «no se registró» de «se registró, pero no llegó la respuesta».
- **Archivo:línea:** `frontend/src/hooks/useSales.ts:48–73`; `frontend/src/app/pos/page.tsx:832–867,899–916`; `backend/src/sales/dto/sales.dto.ts:83–93`; `backend/src/sales/sales.service.ts:247–260,665–673`; `backend/prisma/schema.prisma:633–635`.
- **Cómo se reproduce:** confirmar una venta con stock suficiente, perder la respuesta después de que la base confirme la transacción y volver a confirmar el mismo carrito.
- **Qué rompe:** se generan dos números de venta, dos registros de pago y dos descuentos de stock. MeperPOS **registra** el pago; no ejecuta por sí solo un segundo cargo de tarjeta. Ese cargo adicional puede ocurrir si el cajero repite el cobro en el datáfono.
- **Arreglo propuesto:** generar una clave por intención de cobro y conservarla, junto con el payload, durante los reintentos de resultado incierto. No reutilizarla para una segunda venta deliberada aunque el carrito sea idéntico.

### 3. Anular una venta puede crear stock que nunca se descontó

- **Causa raíz:** la venta solo descuenta stock si el producto lo maneja al venderse. La anulación decide cuánto devolver leyendo la configuración **actual** del producto, sin consultar los movimientos de la venta original.
- **Archivo:línea:** `backend/src/sales/sales.service.ts:466–554,917–985`; `backend/src/sales/sales.controller.ts:109–131`; `backend/src/products/products.service.ts:529–544`; `frontend/src/app/inventory/page.tsx:1185–1193`.
- **Cómo se reproduce:** vender una unidad de un producto que no maneja inventario, activar después «Maneja inventario» y dejar su stock en 10. Anular la venta anterior desde el endpoint administrativo `PUT /api/sales/:id`. El listado y el detalle no ofrecen esa acción en la UI actual.
- **Qué rompe:** quedan 11 unidades y un movimiento `RETURN +1`, aunque esa venta nunca retiró la unidad. El sistema deja disponible stock inexistente.
- **Arreglo propuesto:** revertir los `InventoryMovement` de tipo `SALE` asociados a esa venta, no las cantidades de `SaleItem` en función del flag actual. Si el producto ya no puede recibir stock, resolver ese caso explícitamente sin inventar ni omitir la reversión en silencio.

### 4. El POS ofrece un pago exacto que el servidor rechaza por IVA

- **Causa raíz:** el POS calcula el IVA sin redondearlo por línea y usa ese total crudo para precargar tarjeta, transferencia y el saldo de «Completar con efectivo». El servidor redondea el IVA por línea y luego compara el importe recibido contra su propio total.
- **Archivo:línea:** `frontend/src/app/pos/page.tsx:758–787,1049–1057`; `frontend/src/components/pos/PaymentConfirmationModal.tsx:71–77,110–133,156–167,264`; `backend/src/sales/sale-pricing.ts:160–169`; `backend/src/sales/sales.service.ts:338–374`.
- **Cómo se reproduce:** vender un producto de $1.005 con IVA del 19%, aplicar 15% de descuento a la línea y confirmar el importe precargado con tarjeta. El POS envía `1016.5575`; el servidor exige `1016.56`.
- **Qué rompe:** el cajero ve un pago listo para confirmar, pero el servidor lo rechaza como insuficiente y no registra la venta. El problema también alcanza al pago mixto cuando se completa el saldo con el mismo cálculo.
- **Arreglo propuesto:** precargar y validar el pago contra un total canónico del servidor, con una regla explícita de redondeo para el IVA por línea y la comparación de importes. Probar el caso en que el impuesto redondea hacia arriba; redondear solo la comparación no corrige por sí mismo un total precargado distinto.

### 5. Una cotización financiada puede quedar pagada sin poder registrar la venta

- **Causa raíz:** la iniciación congela el total calculado con números de punto flotante. La finalización reconstruye el importe con decimales exactos y rechaza una diferencia de un centavo. Ese rechazo ocurre después de exigir saldo cero.
- **Archivo:línea:** `backend/src/loans/loans.service.ts:228–249,293–345,733–740,762–769`; `backend/src/sales/sale-quote-storage.ts:51`; `backend/src/loans/loans.pos-initiation.spec.ts:1605–1637,1659–1681`.
- **Cómo se reproduce:** usar el caso del test existente del contrato de financiación del POS: precio `284.34`, 10 unidades, descuento de línea `17.10`, IVA 5% y descuento global `1569.23`. La cotización queda en `1398.38`; tras cobrarla por completo, el cierre reconstruye `1398.39` y devuelve conflicto. Ese caso usa un descuento global que el POS actual **no permite ingresar** desde su pantalla normal.
- **Qué rompe:** la venta final no existe, el saldo ya está en cero y el stock sigue reservado. Reintentar el cierre no cambia el cálculo. Los tests existentes documentan el rechazo tanto con facturación electrónica activa como inactiva.
- **Arreglo propuesto:** congelar y reconstruir la cotización con la misma aritmética decimal y la misma regla de redondeo. Tratar las cotizaciones ya emitidas por separado, sin modificar unilateralmente el importe acordado.

## Severidad media

### 6. Las ventas pausadas quedan visibles para otra sesión del mismo navegador

- **Causa raíz:** `paused_sales` es una clave global de `localStorage`; el contenido no lleva identificador de organización ni de usuario y sobrevive al cierre de sesión.
- **Archivo:línea:** `frontend/src/hooks/usePausedSales.ts:7–15,39–70,86–114`; `frontend/src/contexts/AuthContext.tsx:275–281`; `frontend/src/components/pos/PausedSalesModal.tsx:114–116`; `backend/src/sales/sales.service.ts:277–281`.
- **Cómo se reproduce:** en un navegador compartido, cerrar un turno dejando una venta pausada con cliente asignado. Iniciar el siguiente turno con otra cuenta y abrir «Reanudar».
- **Qué rompe:** el listado puede mostrar nombres de clientes, productos y precios de la sesión anterior, incluso si cambia la organización. No encontré que el backend permita concretar una venta con productos ajenos a la organización actual.
- **Arreglo propuesto:** aislar los borradores por organización y usuario, cargar solo los del contexto activo y descartar el estado en memoria al cambiar de sesión. No adjudicar automáticamente los borradores globales existentes a la siguiente cuenta.

### 7. El POS acepta cantidades que ya no están disponibles para vender

- **Causa raíz:** el carrito usa stock físico como tope, aunque el servidor devuelve disponibilidad neta de reservas. Al reanudar un carrito, actualiza el tope pero conserva la cantidad anterior aunque exceda ese nuevo máximo.
- **Archivo:línea:** `frontend/src/lib/product-type.ts:44–49`; `frontend/src/app/pos/page.tsx:138–176,538–560,1013–1033`; `backend/src/products/products.service.ts:360–368,958–965`; `backend/src/sales/sales.service.ts:494–520`.
- **Cómo se reproduce:** con 10 unidades físicas y 3 reservadas, agregar 8 a un carrito. Variante: pausar 5 unidades, vender 3 desde otra terminal cuando quedaban 5 y reanudar el carrito.
- **Qué rompe:** el cajero puede llegar al cobro con una cantidad invendible y enterarse recién al confirmar. El backend **sí** protege el stock: rechaza la venta.
- **Arreglo propuesto:** usar la disponibilidad neta que devuelve el servidor para los topes y, al reanudar, señalar las líneas que excedan el disponible y exigir su revisión antes del cobro. Mantener la validación transaccional como última defensa.

### 8. Un cambio de precio deja al POS cobrando sobre un total desactualizado

- **Causa raíz:** la línea conserva el precio efectivo del momento en que se agregó. Al confirmar, el servidor resuelve el precio vigente. Si ambos difieren, el POS no actualiza la línea ni le pide al cajero reconfirmar el nuevo importe antes del pago.
- **Archivo:línea:** `frontend/src/app/pos/page.tsx:96–124,173,782–787,832–867,1049–1057,1647–1664`; `backend/src/sales/sale-pricing.ts:54–78`; `backend/src/sales/sales.service.ts:366–406`.
- **Cómo se reproduce:** agregar un producto durante una promoción, dejar que venza y confirmar un pago por el importe que sigue mostrando el carrito. Para el caso inverso, activar una promoción después de agregarlo.
- **Qué rompe:** si el precio subió, el pago se rechaza y volver a confirmar sin cambiar el carrito no resuelve nada. Si bajó, tarjeta o transferencia pueden rechazarse por excedente; en efectivo, el cambio correcto se muestra recién en el comprobante posterior al registro. **El servidor no persiste el precio viejo.**
- **Arreglo propuesto:** revalidar precios antes de abrir el cobro y pedir confirmación cuando cambie una línea. Si el precio vuelve a cambiar antes de registrar, devolver un resultado que permita actualizar el carrito y reconfirmar.

### 9. Reanudar sobrescribe el carrito activo y puede mezclarle una línea ajena

- **Causa raíz:** reanudar reemplaza el carrito actual sin confirmación y no limpia la acción «Deshacer» de la última línea eliminada. Esa acción sigue operando sobre el carrito que esté activo al pulsarla.
- **Archivo:línea:** `frontend/src/app/pos/page.tsx:983–985,1000–1035,1454–1488`; `frontend/src/hooks/useCartUndo.ts:89–114`; `frontend/src/components/pos/PausedSalesModal.tsx:114–116`.
- **Cómo se reproduce:** con una venta pausada y un carrito activo, eliminar una línea del activo, reanudar la venta pausada antes de que expire «Deshacer» y tocar esa acción.
- **Qué rompe:** el carrito activo anterior se pierde sin aviso y una línea de ese carrito puede terminar en la venta reanudada, bajo otro cliente o descuento.
- **Arreglo propuesto:** confirmar o permitir pausar el carrito activo antes de reemplazarlo; limpiar el historial de deshacer al cambiar de carrito y retirar el borrador pausado solo después de completar la reanudación.

### 10. Dashboard y Economía muestran ingresos desactualizados después de una anulación

- **Causa raíz:** crear una venta invalida `dashboard:` pero no `financial:`. Anular no invalida ninguna de las dos cachés. Ambas guardan resultados durante cinco minutos.
- **Archivo:línea:** `backend/src/sales/sales.service.ts:655–660,917–990`; `backend/src/reports/reports.service.ts:584–610,967–990,1114`; `frontend/src/hooks/useReports.ts:40–60`; `frontend/src/hooks/useSales.ts:69–89`.
- **Cómo se reproduce:** consultar Dashboard y Economía para un rango que incluya una venta, anularla por el endpoint administrativo y pedir nuevamente esos mismos reportes antes de que venza la caché. Para Economía, también ocurre al crear una nueva venta después de la primera consulta.
- **Qué rompe:** un reporte recién solicitado puede seguir contando como ingreso una venta anulada, u omitir una venta nueva en Economía. El dato persistido es correcto; la lectura para conciliación no.
- **Arreglo propuesto:** invalidar ambas familias de claves para la organización después de confirmar las mutaciones de venta, y alinear con ello las invalidaciones del cliente donde corresponda.

### 11. El POS deja aplicar 100% de descuento pero no deja confirmar la venta

- **Causa raíz:** el descuento de línea admite el 100% y el backend acepta una venta de total cero con pago cero. El modal del POS exige al menos un importe de pago positivo para habilitar «Confirmar pago».
- **Archivo:línea:** `frontend/src/components/pos/DiscountModal.tsx:86–105`; `frontend/src/components/pos/PaymentConfirmationModal.tsx:130–133,415`; `backend/src/sales/dto/sales.dto.ts:38–53`; `backend/src/sales/sale-pricing.ts:89–95`; `backend/src/sales/sales.service.ts:357–408`.
- **Cómo se reproduce:** aplicar 100% de descuento a la única línea y seleccionar «Finalizar venta».
- **Qué rompe:** el cajero no puede registrar la entrega de la unidad ni su salida de stock desde el POS, aunque la operación es válida para el endpoint.
- **Arreglo propuesto:** incorporar un estado de confirmación explícito para total cero, sin pedir un importe positivo, y probar que se registra una única salida de stock por la venta bonificada.

### 12. La financiación calcula IVA sobre una base que todavía incluye el descuento global

- **Causa raíz:** Ventas reparte el descuento global entre las bases antes de calcular el IVA. La cotización financiada aplica el descuento después de calcular el impuesto y reconstruye la venta final con esa misma regla distinta.
- **Archivo:línea:** `backend/src/sales/sales.service.ts:302–350`; `backend/src/sales/sale-pricing.ts:352–402`; `backend/src/loans/loans.service.ts:306,341,704–740`; `backend/src/loans/loans.pos-initiation.spec.ts:1210–1215`; `frontend/src/app/pos/page.behavior.test.tsx:2143–2148`.
- **Cómo se reproduce:** usar el contrato de financiación del POS con una base de `150.00`, IVA del 19% y descuento global de `10.00`. El caso existente fija `168.50` financiados; la regla de Ventas da IVA `26.60` y total `166.60`. El POS actual no tiene un control para ingresar ese descuento global.
- **Qué rompe:** el mismo carrito tiene distinta base de IVA y distinto total según cómo se registre. Es un problema del contrato que acepta el descuento global, no de todos los cobros financiados del POS.
- **Arreglo propuesto:** usar la misma asignación de descuentos y las mismas bases de IVA para cotizar y registrar nuevas ventas. Preservar los importes de cotizaciones ya aceptadas hasta definir su tratamiento.

## Descartados

- **El checkout concurrente no descuenta stock sin control.** La venta comprueba disponibilidad neta y condiciona la escritura a versión, reserva y stock dentro de la transacción (`backend/src/sales/sales.service.ts:494–554`). Los hallazgos de disponibilidad del POS no son casos de sobreventa persistida.
- **Dos anulaciones concurrentes no duplican por sí solas la devolución.** La transición a `CANCELLED` reclama atómicamente una venta todavía `COMPLETED` (`backend/src/sales/sales.service.ts:917–935`). El defecto confirmado es **qué** stock devuelve la anulación que sí gana.
- **No confirmé un defecto en la regla general de cambio para pagos mixtos.** La restricción de devolver cambio solo contra efectivo está en cliente y servidor (`frontend/src/app/pos/page.tsx:804–828`; `backend/src/sales/sales.service.ts:390–411`). El caso confirmado es la divergencia del importe usado para iniciar el cobro.
- **No reporto como bug la ausencia de un botón de anulación.** La operación administrativa existe y la UI no la expone, pero no encontré evidencia de que el producto prometa anular desde esa pantalla.

## Resumen

- **Plata y stock:** una cantidad fraccionaria puede persistirse truncada sin corregir el importe; un reintento puede duplicar la venta; una anulación puede inventar stock.
- **Cobro:** POS y servidor discrepan en el total exacto con IVA; una cotización financiada puede quedar pagada y sin venta final.
- **Operación:** hay rechazos tardíos por stock o precio, cruces entre carritos pausados, ventas de $0 bloqueadas y reportes temporalmente desactualizados.
- **Verificación:** evidencia estática y tests existentes leídos; sin ejecución de reproducción ni cambios al repositorio.

## PRs chicas propuestas

1. **Cantidad entera en Ventas:** validación temprana y regresión del endpoint.
2. **Idempotencia del checkout POS:** clave estable durante reintentos de resultado incierto.
3. **Anulación basada en movimientos originales:** revertir solo stock efectivamente descontado.
4. **Pago exacto con IVA:** total canónico para precarga, pago mixto y validación.
5. **Cotización financiada decimal:** eliminar la deriva entre emisión y registro final.
6. **Base de IVA en financiación:** alinear el descuento global en cotizaciones nuevas.
7. **Disponibilidad al vender y reanudar:** usar stock neto y exigir revisión de cantidades.
8. **Revalidación de precios antes del cobro:** mostrar diferencias y pedir reconfirmación.
9. **Aislamiento de ventas pausadas:** separar borradores por organización y usuario.
10. **Reanudación segura:** proteger el carrito activo y limpiar «Deshacer».
11. **Confirmación de ventas de $0:** permitir el registro bonificado sin cobro.
12. **Invalidación de reportes de ventas:** refrescar Dashboard y Economía después de cada mutación relevante.

FIN INFORME MODULO 1