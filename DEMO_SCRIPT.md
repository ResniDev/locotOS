# locotOS demo script

Issue [#10](https://github.com/ResniDev/locotOS/issues/10) allocates three minutes and asks the team to rehearse to 2:50. The intervals below end at 2:50, leaving ten seconds of slack. Assign one driver and one narrator before the run; keep those roles fixed. Both developers should prepare for the two-minute question period. The quoted Spanish is the narration; actions and cues are in English.

The scenario values below are expected targets. The HTTP suite and one local browser rehearsal have exercised parts of the scenario, but two full runs on the demo devices are pending. Record actual timings and observations in [REHEARSAL.md](REHEARSAL.md). Do not read a target as an observed result if the screen differs.

## Before the clock starts

Start from the `opening` checkpoint and open the manager, two independent cashier sessions, kitchen, and bar on the demo network. Preload the carts for PED-101 and PED-102 without confirming them. Keep the synthetic supplier message from [README.md](README.md#assistant-configuration) ready to paste. Check that a configured model responds, and keep the manual forms ready. See [REHEARSAL.md](REHEARSAL.md#device-setup) for routes, network preparation, and reset commands.

## 0:00–0:20 · Supplier quote

Driver: In manager quote capture, paste the synthetic message. Review the candidate for PROV-01, INS-01 and 56 Bs/kg, then apply it. Point to the three current margins.

Narrator: “Esta mañana el frigorífico subió la carne de 48 a 56 bolivianos por kilo. Revisamos la cotización antes de aplicarla. Es un aumento del 16,7 por ciento y cambia el margen de nuestros platos.”

Fallback: If capture fails, enter PROV-01, beef, 56 and Bs/kg in the manual quote form and save. If the quote cannot be applied, stop the server and use the `after-quote` checkpoint as described in [REHEARSAL.md](REHEARSAL.md#checkpoints); say that the checkpoint applied the quote. Restarting takes time, so use a prepared backup if available.

## 0:20–1:20 · Orders and service

Driver: Confirm PED-101 and PED-102 at the same moment from the two cashiers, then enter and confirm PED-103. Show the kitchen and bar tickets for 101. Ready the kitchen ticket first, then the bar ticket; show the cashier's delivery action once both are ready. Do not claim a specific waiting label unless it appears.

Narrator: “Dos cajas reciben pedidos al mismo tiempo. La primera vende seis silpanchos clásicos y cuatro jugos para la mesa tres. La segunda vende cuatro clásicos, cuatro trancapechos y dos gaseosas para llevar. Registramos también el pedido de la mesa uno. Cocina y bar reciben sus tareas por separado. Cuando ambos terminan, caja puede entregar el pedido. El inventario se descuenta al aceptar la venta, no al marcar una tarea como lista.”

Fallback: If order entry fails, use `after-orders` under the checkpoint procedure, restart, and show the existing tickets. Explain that the orders were restored from a checkpoint. If a station device fails, open its role route on the laptop. Never retry a sale with a new key merely to fill time; recover the pending sale through the cashier flow.

## 1:20–1:50 · Results and stock

Driver: Show sales and inventory in manager, open the beef ledger, and show the cashier's remaining-portion badge. The expected figures are 504 Bs in sales, 440 g beef, 500 g oranges, 92 containers and two below-minimum supplies.

Narrator: “La venta esperada es de 504 bolivianos. La carne baja de dos mil quinientos a cuatrocientos cuarenta gramos; la naranja queda en quinientos. Ambas están bajo el mínimo. Aquí vemos los movimientos de carne y, en caja, quedan tres porciones de silpancho clásico por la carne disponible.”

Fallback: If the badge or ledger is unavailable, show the manager inventory and explain only what is visible. If the values differ, report the actual screen and move on; do not present the expected numbers as a successful observation.

## 1:50–2:35 · Purchase decision

Driver: Ask the purchase assistant to repeat orders 101, 102 and 103 with an 80 Bs budget and without requiring the post-batch minimum. Show the result, then ask “¿Y con 110?”. Review the feasible proposal, select **Guardar propuesta**, then **Aprobar compra**. Do not register a receipt during this beat.

Narrator: “¿Cuánto necesitamos para repetir estos tres pedidos con ochenta bolivianos? La compra cuesta ciento ocho con setenta y dos, así que faltan veintiocho con setenta y dos. Reponer solamente hasta el mínimo cuesta setenta con dieciséis, pero no alcanza para el mismo lote. Con ciento diez quedan uno con veintiocho. El modelo interpreta la solicitud; el cálculo lo hace el motor y la encargada aprueba. El stock aumenta recién al registrar la recepción física.”

Fallback: If the assistant is unavailable or asks an unexpected question, use the purchase form with orders 101, 102 and 103 selected, budget `80`, and stock allowed to end below the minimum. Change the budget to `110`, review the recalculated purchase, then save and approve. If approval reports changed inputs, review the revised proposal before approving.

If the run is ahead of schedule, show the two supplier messages after approval. Leave the WhatsApp and receipt actions untouched during the pitch.

## 2:35–2:50 · Impact and evidence

Driver: Show slide 4 of the [pitch deck](SLIDES.md). Keep the evidence page ready for questions.

Narrator: “Con estos mismos pedidos y precios de venta, la subida de la carne reduce la contribución en dieciséis con cuarenta y ocho bolivianos. Es una cifra del escenario, no un ahorro medido. Las pruebas automáticas comparan el cálculo del asistente y del formulario con un modelo simulado; la evaluación con modelos reales y los tiempos humanos siguen pendientes.”

If live evaluation results are verified before the pitch, replace the final sentence with one measured result, naming its method and sample. Do not invent an evaluation number or a time saving. The contribution excludes wages, rent and other operating expenses. See [IMPACT.md](IMPACT.md) and [RESPONSIBLE_AI.md](RESPONSIBLE_AI.md#evidence).

## Packaging and freeze checklist

The following are pending until the team records evidence. Re-read the organizer's instructions before hand-in; the schedule below is the plan in issue #10, not evidence of submission.

- [ ] A person other than the setup author verifies the README commands from a fresh clone, preferably on a second machine.
- [ ] Run the full demo twice on the intended devices in at most 3:00; log durations and results in [REHEARSAL.md](REHEARSAL.md). Test the venue network.
- [x] Prepare the [five-slide deck](SLIDES.md). The AI comparison labels live provider and human measurements as pending.
- [ ] Rehearse judge questions. Each developer draws five at random from the [question bank](IMPACT.md#judge-questions) and answers each within 30 seconds. Record the outcomes in [REHEARSAL.md](REHEARSAL.md).
- [ ] Record a clean backup run, keep a local copy and upload it. Capture screenshots of each beat. Link the video and screenshots from the README once they exist.
- [ ] Verify the README covers setup, demo, data sources and synthetic data, prompts and configuration, declaration, responsible AI, impact, rehearsal and evaluation results. Check the [AI declaration](AI_DECLARATION.md).
- [ ] Pack the charged laptop, charger and power strip; test the hotspot.
- [ ] At 10:30, freeze features and rehearse twice through 11:15. Record the backup and tag `v1.0-submission` at 11:15. At 11:30, hand in the repository, video, slides and declaration after checking organizer instructions. The issue lists 12:00 as the official freeze before 12:30 pitches; verify these times with the organizer.
- [ ] Review the staged diff for unrelated edits, private transcripts, local account paths and credentials before publishing. Preserve the event's continuous history; do not rewrite `main`.
