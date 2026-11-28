# Contexto y escenario oficial

El control manual dispersa ventas, recetas, cotizaciones y mermas. El desafío pide conectar esos registros para que un pedido descuente insumos, llegue al área correcta y permita revisar el margen cuando cambie un costo. Hay tres perfiles operativos: Mesero/Caja, Cocina/Barra y Administración.

## Fuentes y alcance

El enunciado «Desafío Hackathon Cbba.» establece el flujo obligatorio. El paquete de referencia abarca menú, recetas, proveedores, precios históricos, inventario, pedidos/ventas y mermas. Contiene cinco productos y trece insumos medidos en g, ml y unidades. Los dos briefs TURNO entregados son copias idénticas. De ellos proceden la convención de apertura y los resultados derivados que usamos como referencia de planificación. Las conversaciones con Astra aportan opciones de diseño. El nombre elegido para este repositorio es **locotOS**.

Consultar los datos de origen antes de implementar su carga. [Paquete de referencia del organizador](https://docs.google.com/document/d/101Ppich2-ihLZGy35lj7LO6UvwGwXWLHfP6CC2SGboU/edit) · [Reglamento enlazado en el enunciado](https://docs.google.com/document/d/1bSqyQmUu3POTQRNZLrNkJIHCr6jijMFFxgH5A6tNgjU/edit)

## Una corrida reproducible

1. Partir de la instantánea inicial, con 2.500 g de carne, 3.500 g de naranja y 100 envases. Los pedidos 098–100 y las mermas anteriores ya forman parte del contexto de apertura. Dejar 101–103 por ingresar.
2. Registrar la cotización de PROV-01 para la carne INS-01, de 48 a 56 Bs/kg. El costo activo pasa de 0,048 a 0,056 Bs/g.
3. Aceptar los tres pedidos concurrentes con las cantidades siguientes.

| Pedido | Modalidad | Cocina | Barra | Total |
|---|---|---|---|---:|
| 101 | Mesa 3 | 6 clásicos | 4 jugos | 208 Bs |
| 102 | Para llevar | 4 clásicos y 4 trancapechos | 2 sodas | 216 Bs |
| 103 | Mesa 1 | 2 trancapechos | 2 jugos y 2 sodas | 80 Bs |

**Resultados esperados.** Ingresan 504 Bs. Los diez clásicos consumen 1.400 g de carne y los seis trancapechos otros 660 g. Quedan **440 g de carne**. Cada jugo consume 500 g de naranja, aunque se sirva en vaso de 400 ml. Quedan **500 g de naranja**. Ambos saldos disparan alerta por estar por debajo de sus mínimos de 1.500 g y 2.000 g, respectivamente. El pedido 102 consume un envase por plato, ocho en total. Quedan 92 envases.

| Plato | Costo de receta antes → después (Bs) | Margen sobre venta antes → después |
|---|---:|---:|
| Clásico | 11,40 → 12,52 | 59,3 % → 55,3 % |
| Especial | 15,40 → 17,00 | 56,0 % → 51,4 % |
| Trancapecho | 9,545 → 10,425 | 56,6 % → 52,6 % |

Los márgenes de la tabla usan la receta base. Al valorar la canasta completa se incluyen 6,40 Bs de envases. Con los mismos precios de venta, la contribución a partir del costo de receta baja de 286,73 a 270,25 Bs. Su caída es 16,48 Bs. Gastos como alquiler y salarios quedan fuera del cálculo.

## Evaluación y entrega del evento

La rúbrica asigna 25 puntos al prototipo, 25 a la IA y su comparación, 20 al impacto local y 10 a cada uno de estos aspectos: defensa, uso responsable y viabilidad. El enunciado contempla hasta cinco puntos adicionales por funcionamiento offline o con baja conectividad, soporte en inglés o IA avanzada con mejora medida.

La entrega final deberá incluir aplicación funcional, instrucciones comprobadas de instalación y ejecución, historial de commits durante el evento, video o capturas de respaldo, presentación de hasta cinco diapositivas y declaración de uso de IA. El jurado reserva tres minutos para demostrar el caso y dos para preguntas.
