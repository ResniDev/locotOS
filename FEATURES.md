# Features and acceptance criteria

All features below are planned. Use the figures in the [live scenario](CONTEXT.md) as expected results when testing the first implementation.

| Scope | Operator action | Acceptance check |
|---|---|---|
| Required | The cashier selects table service or takeaway and adds menu items. | All five products are available. The cashier sees the total before confirming each of the three official orders. |
| Required | Kitchen and bar staff advance their tickets from Pending to In preparation to Ready. | Food appears in the kitchen and drinks at the bar. A mixed order becomes ready only when both stations finish. |
| Required | The cashier confirms a sale. | All ingredient and packaging deductions succeed together. Retrying returns the accepted order. A shortage rolls back the order. Later preparation and delivery leave stock unchanged. |
| Required | The manager reviews sales and low stock. | The three tickets total 504 Bs. Exactly two alerts appear, for beef and oranges. Each sale retains its original selling prices. |
| Required | The manager enters the 56 Bs/kg supplier quote. | All three food margins match the context table. The costs of juice and soda stay the same. |
| Selected AI feature | The manager describes the next batch and spending limit. | The assistant extracts constraints, clarifies ambiguity, and presents a reviewable proposal calculated from recipes and inventory. |
| First extension | The cashier checks how many portions remain. | After the official batch, stock supports 3 classic silpanchos **or** 4 trancapechos **or** 2 special silpanchos. Check every ingredient for each alternative. |

## Purchase recommendation acceptance case

> I want to repeat those three orders with the same service modes. I have 80 Bs. Keep recipes and selling prices fixed. Stock can finish below its minimum.

| Method | Purchase cost | Expected explanation |
|---|---:|---|
| Traditional rule: refill to minimum | 70.16 Bs | Buy 1,060 g of beef and 1,500 g of oranges. This restores both minimums but falls short of the requested batch. |
| Form using the batch calculation | 108.72 Bs | The batch needs another 1,620 g of beef at 0.056 Bs/g and 2,500 g of oranges at 0.0072 Bs/g. The other eleven supplies suffice. |
| Assistant using the same calculation | 108.72 Bs | Identify the 28.72 Bs budget shortfall and ask whether the manager can change the budget or quantities. |

The manager specifies the batch. This scenario assumes purchases in normalized units with no freight or minimum pack size. Raising the budget to 110 Bs leaves 1.28 Bs. If a sale or quote changes the inputs before approval, recalculate the proposal. Approval records the decision. Stock increases on physical receipt.
