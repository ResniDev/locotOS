# Funciones y criterios de aceptación

Todas las funciones están planificadas. Los resultados numéricos son valores esperados para evaluar una implementación futura.

| Prioridad | Función | Cómo se acepta |
|---|---|---|
| Obligatoria | Caja registra mesa o pedido para llevar | Elige entre los cinco productos del menú, muestra el total antes de confirmar y reproduce los tres tickets del [escenario oficial](CONTEXT.md). |
| Obligatoria | Comandas por área | Cocina recibe solo platos y Barra solo bebidas. Cada área avanza de Pendiente a En preparación y Listo. El pedido completo queda listo al finalizar ambas áreas aplicables. |
| Obligatoria | Consumo de recetas y envases | La aceptación descuenta todos los insumos una vez. Un reintento devuelve el mismo pedido. Un faltante revierte la operación completa. Preparar y entregar conservan el saldo. |
| Obligatoria | Ventas y alertas | El administrador ve los 504 Bs de la tanda y exactamente dos alertas, carne y naranja. Las tres ventas conservan los precios con que se aceptaron. |
| Obligatoria | Cotización y margen | Al cargar 56 Bs/kg por el formulario del proveedor, cambian los tres márgenes de platos según la tabla de contexto. Jugo y soda conservan sus costos. |
| Elección para cubrir la IA obligatoria | Compras para otra hora pico | El administrador describe la canasta y el presupuesto. El asistente identifica restricciones, pregunta por datos ambiguos y presenta una propuesta revisable con cifras del motor de recetas. |
| Siguiente prioridad | La última porción | Tras la tanda oficial, se pueden preparar 3 clásicos **o** 4 trancapechos **o** 2 especiales. Verificar cada alternativa contra todos sus ingredientes. |

## Prueba de la recomendación

«Quiero repetir los tres pedidos con las mismas modalidades. Tengo 80 Bs. Mantén recetas y precios. Al terminar puedo quedar por debajo del mínimo».

| Método | Compra calculada | Qué demuestra |
|---|---:|---|
| Regla tradicional de reposición hasta mínimos | 70,16 Bs | Repone 1.060 g de carne y 1.500 g de naranja. La siguiente tanda requiere más de ambos. |
| Formulario de cobertura con la canasta indicada | 108,72 Bs | Faltan 1.620 g de carne a 0,056 Bs/g y 2.500 g de naranja a 0,0072 Bs/g. Los otros once insumos alcanzan. |
| Asistente con el mismo motor de cobertura | 108,72 Bs | Reconoce la intención, explica el déficit de 28,72 Bs y pregunta si se puede ajustar presupuesto o cantidades. |

Se supone compra por unidad normalizada, sin flete ni tamaños mínimos de paquete. La canasta la define el administrador. Con 110 Bs el plan deja 1,28 Bs disponibles. Aprobarlo registra la decisión. El saldo físico aumenta al recibir mercancía. Si cambia una cotización o entra un pedido entre cálculo y aprobación, volver a evaluar el plan.
