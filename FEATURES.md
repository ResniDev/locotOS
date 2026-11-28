# Features and acceptance criteria

All features below are planned. Use the figures in the [live scenario](CONTEXT.md) as expected results until they are observed in a running application. Each row links to the issue that owns it. Priority tiers, owners, milestones, and cut lines are tracked in [#11](https://github.com/ResniDev/locotOS/issues/11).

| Tier | Meaning |
|---|---|
| P0 · MVP | Required for the official scenario demo |
| P1 · winning | Moves rubric points; start after the P0 items pass |
| P2 · stretch | Only if P1 is done; cut first |

## P0: required scenario and selected AI feature

| Operator action | Acceptance check | Issue |
|---|---|---|
| The cashier selects table service or takeaway and adds menu items. | All five products are available. The cashier sees the total, including the containers line for takeaway, before confirming each of the three official orders. | [#2](https://github.com/ResniDev/locotOS/issues/2) |
| The cashier confirms a sale. | All ingredient and packaging deductions succeed together. Retrying with the same idempotency key returns the accepted order. The same key with a different payload is rejected. A shortage rolls back the order and lists every short supply. Later preparation and delivery leave stock unchanged. | [#2](https://github.com/ResniDev/locotOS/issues/2) |
| Kitchen and bar staff advance their tickets from Pending to In preparation to Ready. | Food appears in the kitchen and drinks at the bar. A mixed order becomes ready only when both stations finish. Each station can write only its own tickets. Screens update without a reload and show a stale banner when disconnected. | [#3](https://github.com/ResniDev/locotOS/issues/3) |
| The manager reviews sales and low stock. | The three tickets total 504 Bs. Exactly two alerts appear, for beef and oranges. Historical orders 098–100 stay visible separately and are excluded from the live total. Each sale retains its original price and cost snapshots. | [#4](https://github.com/ResniDev/locotOS/issues/4) |
| The manager enters the 56 Bs/kg supplier quote. | All three food margins match the context table. Juice and soda costs stay the same. The quote changes no stock quantity. | [#4](https://github.com/ResniDev/locotOS/issues/4) |
| The manager fills in the purchase form for the next batch. | The form repeats selected orders with their service modes, shows the same calculator result the assistant uses, and compares it with minimum-stock replenishment. Approval checks that inputs haven't changed. Receipt adds stock exactly once. | [#5](https://github.com/ResniDev/locotOS/issues/5), [#6](https://github.com/ResniDev/locotOS/issues/6) |
| The manager describes the next batch and spending limit to the assistant. | The assistant extracts constraints, clarifies ambiguity, and presents a reviewable proposal calculated from recipes and inventory. Every number shown comes from the calculator. If the model is unavailable, the form opens with the confirmed fields. | [#7](https://github.com/ResniDev/locotOS/issues/7) |

## P1: features that move rubric points

| Operator action | Acceptance check | Issue |
|---|---|---|
| The manager pastes a supplier's WhatsApp message or a photo of a note. | The assistant proposes the supplier, supply, price, and normalized unit cost, with the source text and affected margins. Local units such as *arroba* need explicit confirmation. Nothing changes until the manager applies the quote. | [#14](https://github.com/ResniDev/locotOS/issues/14) |
| The cashier checks how many portions remain. | After the official batch, stock supports 3 classic silpanchos **or** 4 trancapechos **or** 2 special silpanchos, each limited by beef. Every ingredient is checked for each alternative. Sold-out dishes can't be added. | [#13](https://github.com/ResniDev/locotOS/issues/13) |
| The manager opens a supply's history. | The ledger shows opening stock and each movement, and reconciles to the balance on hand. Beef goes 2,500 → 440 g in three sale lines. | [#12](https://github.com/ResniDev/locotOS/issues/12) |
| Any operator switches language. | The interface is Spanish by default with an English toggle per device. The assistant replies in the language of the request. | [#16](https://github.com/ResniDev/locotOS/issues/16) |
| The manager approves a purchase. | One ready-to-send message per supplier, with totals summing exactly to the proposal. Copying works offline. | [#17](https://github.com/ResniDev/locotOS/issues/17) |
| The team evaluates the assistant. | A committed test set in Spanish and English is compared across the assistant, the form, and a hand calculation, with timing, errors, and model cost. Calculator parity is 100%. | [#9](https://github.com/ResniDev/locotOS/issues/9) |

## P2: stretch

| Operator action | Acceptance check | Issue |
|---|---|---|
| The manager loses internet during service. | The assistant answers from a local model and labels it. With no model available, the form opens. | [#15](https://github.com/ResniDev/locotOS/issues/15) |
| The manager asks how to recover margin. | "Keep my margin" triggers a question showing both readings: same Bs per dish or same percentage. Results are advisory and never change menu prices. | [#18](https://github.com/ResniDev/locotOS/issues/18) |
| Staff watch an order in progress. | Tickets show elapsed time. When the kitchen finishes while drinks are pending, the cashier and bar see the gap. | [#19](https://github.com/ResniDev/locotOS/issues/19) |

## Fixed-camera table monitoring

These priorities apply to the dining-room extension.

| Priority | Operator action and acceptance check | Task |
|---|---|---|
| P0 | The manager maps the seats to table IDs and captures an empty reference. A fixed camera supplies local occupancy estimates for multiple tables, including an unknown state when evidence is unreliable. | [#27](https://github.com/ResniDev/locotOS/issues/27) |
| P0 | The cashier sees an unacknowledged occupied table after 90 seconds and can confirm a visit. Matched dine-in orders suppress the prompt. Stale observations expire. | [#28](https://github.com/ResniDev/locotOS/issues/28) |
| P1 | A tester runs the synthetic camera workflow, checks that rehearsal data stays out of live service, and measures the cost of processing each frame. | [#29](https://github.com/ResniDev/locotOS/issues/29) |
| P1 | Restaurant staff compare predictions with timed observations during a representative shift, including bags, occlusion and lighting changes. Field results are pending. | [#30](https://github.com/ResniDev/locotOS/issues/30) |

## Purchase recommendation acceptance case

> I want to repeat those three orders with the same service modes. I have 80 Bs. Keep recipes and selling prices fixed. Stock can finish below its minimum.

| Method | Purchase cost | Expected explanation |
|---|---:|---|
| Traditional rule: refill to minimum | 70.16 Bs | Buy 1,060 g of beef and 1,500 g of oranges. This restores both minimums but leaves beef 560 g and oranges 1,000 g short of the requested batch. |
| Form using the batch calculation | 108.72 Bs | The batch needs another 1,620 g of beef at 0.056 Bs/g and 2,500 g of oranges at 0.0072 Bs/g. The other eleven supplies suffice. |
| Assistant using the same calculation | 108.72 Bs | Identify the 28.72 Bs budget shortfall and ask whether the manager can change the budget or quantities. |

The manager specifies the batch. This scenario assumes purchases in normalized units with no freight or minimum pack size. Raising the budget to 110 Bs leaves 1.28 Bs. If a sale or quote changes the inputs before approval, recalculate the proposal. Approval records the decision. Stock increases on physical receipt.

If the request omits the minimum-stock sentence, the assistant asks which policy applies and shows both costs. Requiring final stock at or above minimum costs 214.44 Bs: 3,120 g of beef, 4,500 g of oranges, 120 g of rice, and 1,060 g of potatoes.
