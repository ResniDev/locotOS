# Guía de buenas prácticas

## Diseñar alrededor del turno

Como arquitectura de partida, usar una laptop con una API local y SQLite como única autoridad para los pedidos. Caja, Cocina, Barra y Administración pueden ser vistas de navegador. Servir los recursos visuales desde la laptop. Comprobar por separado el corte de internet y la pérdida de conexión con esa laptop. En el segundo caso, mostrar el estado de desconexión y conservar el pedido sin confirmarlo hasta conocer el resultado de la API.

## Proteger cada venta

- Aceptar el pedido en una transacción corta que compruebe disponibilidad y registre cabecera, líneas, comandas y movimientos de inventario. Usar una clave de idempotencia para recuperar la misma venta ante un doble clic o una respuesta perdida.
- Si dos cajas intentan vender la última porción, volver a comprobar el stock dentro de la transacción. Verificar que solo una venta se confirme y que el saldo sea válido.
- Normalizar compras a g, ml o unidades antes de aplicar recetas. Conservar precisión decimal y redondear al presentar el resultado. Para el margen usar (precio de venta − costo de receta) / precio de venta. Etiquetar la contribución en Bs por separado.
- Guardar el precio y el costo vigentes de cada línea al aceptar la venta. Mantener fecha y proveedor de las cotizaciones para poder explicar por qué cambia el margen actual.
- Aplicar permisos en la API. Caja confirma pedidos, Cocina y Barra actualizan sus comandas y Administración revisa cotizaciones y planes.

## Hacer comprobable la IA

El modelo extrae objetivo, canasta, presupuesto y restricciones. El motor comprueba los ingredientes y devuelve faltantes, costos y viabilidad. La pantalla toma sus cifras de ese resultado. Ante una intención ambigua, pedir la aclaración mínima. Ante un fallo del proveedor, ofrecer el formulario equivalente con los campos ya confirmados e indicar el método utilizado.

Evaluar una solicitud completa, otra ambigua y otra inviable con el mismo inventario y motor. Registrar restricciones interpretadas, aclaraciones, errores, tiempo y costo observado por consulta. Publicar también los casos en que el formulario resulte más rápido. La revisión humana debe preceder cualquier cambio operativo.

## Preparar la demostración

1. Validar primero una venta mixta y sus comandas. Después verificar los tres pedidos concurrentes, los ocho envases, las dos alertas y los márgenes de referencia. Repetir desde la misma apertura para detectar descuentos duplicados.
2. Ensayar tres minutos: dedicar los primeros 30 segundos al alza de la carne, 60 segundos a los pedidos y las comandas, 35 segundos a stock y márgenes y 55 segundos a comparar la recomendación y cambiar el presupuesto.
3. Antes de entregar, ejecutar la instalación desde una copia limpia, completar el README con los comandos probados y preparar las capturas o el video. Conservar commits reales durante el evento. En la declaración de IA distinguir la ayuda al equipo de la IA que usa el administrador, documentando datos enviados, límites y revisión humana.
