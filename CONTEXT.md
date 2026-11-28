# Challenge context

Silpanchería El Valle tracks orders, ingredient prices, inventory, and waste in separate records. The challenge asks teams to connect those records across three roles: server/cashier, kitchen/bar staff, and manager. The manager needs to see how a supplier price change affects the dishes the restaurant sells.

## Sources and assumptions

The organizer's challenge defines the required workflow and live demonstration. Its seven data tables cover menu items, recipes, suppliers, price history, opening inventory, orders and sales, and waste. The dataset has five products and thirteen ingredients or supplies, measured in grams, milliliters, or individual units. The two supplied TURNO briefs are identical. They provide the opening-state convention and derived figures used below. The Astra discussions supply optional design ideas. [Organizer's data pack](https://docs.google.com/document/d/101Ppich2-ihLZGy35lj7LO6UvwGwXWLHfP6CC2SGboU/edit) · [Event rules linked by the organizer](https://docs.google.com/document/d/1bSqyQmUu3POTQRNZLrNkJIHCr6jijMFFxgH5A6tNgjU/edit)

## Live scenario

1. Open with 2,500 g of beef, 3,500 g of oranges, and 100 takeaway containers. Orders 098–100 and historical waste predate this snapshot. Orders 101–103 enter during the demo.
2. Record supplier PROV-01's new quote for beef (INS-01). The price rises from 48 to 56 Bs/kg, taking the active cost from 0.048 to 0.056 Bs/g. Bs denotes Bolivian bolivianos.
3. Accept the following three concurrent orders.

| Order | Service | Kitchen | Bar | Total |
|---|---|---|---|---:|
| 101 | Table 3 | 6 classic silpanchos | 4 orange juices | 208 Bs |
| 102 | Takeaway | 4 classic silpanchos and 4 trancapechos | 2 sodas | 216 Bs |
| 103 | Table 1 | 2 trancapechos | 2 orange juices and 2 sodas | 80 Bs |

**Expected sales and inventory.** Sales total 504 Bs. Ten classic silpanchos use 1,400 g of beef and six trancapechos use 660 g, leaving **440 g of beef**. Each 400 ml juice requires 500 g of oranges. Six juices leave **500 g of oranges**. These are the only two balances below minimum stock (1,500 g and 2,000 g respectively). Order 102 consumes eight containers, one for each food portion, leaving 92.

| Dish | Recipe cost before → after (Bs) | Margin on sales before → after |
|---|---:|---:|
| Classic silpancho | 11.40 → 12.52 | 59.3% → 55.3% |
| Special silpancho | 15.40 → 17.00 | 56.0% → 51.4% |
| Trancapecho | 9.545 → 10.425 | 56.6% → 52.6% |

Dish margins use the base recipe. The full batch includes 6.40 Bs in packaging. At the same selling prices, revenue less recipe and packaging costs falls from 286.73 to 270.25 Bs, a loss of 16.48 Bs in contribution. Rent, wages, and other operating expenses are outside this calculation.

## Judging and submission

The rubric assigns 25 points to prototype and engineering, 25 to AI and its comparison with a traditional method, 20 to local impact, and 10 each to the demo and technical defense, responsible use of data and AI, and viability. Offline or low-connectivity operation, English language support, or an advanced AI technique with measured improvement can earn up to five bonus points.

The final submission requires a working application, verified setup and run instructions, a continuous commit history during the event, a backup video or screenshots, at most five slides, and an AI-use declaration. The live demo lasts three minutes, followed by two minutes of questions.
