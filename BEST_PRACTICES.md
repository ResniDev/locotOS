# Engineering and demo guide

## Keep the restaurant running locally

The proposed architecture uses one laptop running a local API and SQLite, with browser views for the cashier, kitchen, bar, and manager. Serve interface assets locally. Test a loss of internet while the local network still works. Then disconnect a station from the laptop. It should show that confirmation is pending and recover the result from the API before retrying a sale.

## Protect each sale

- In one short transaction, check availability and record the order, lines, station tickets, and inventory movements. An idempotency key lets a client recover an accepted order after a double click or lost response.
- Have two cashiers compete for the last portion. Check availability inside the transaction and verify that exactly one sale succeeds.
- Normalize purchase costs to grams, milliliters, or units. Use exact decimal arithmetic and round for display after aggregation. Calculate margin as (selling price − recipe cost) / selling price, displayed as a percentage. Show contribution per dish separately in Bs.
- Snapshot line prices and costs when accepting each sale. Keep the date and supplier of each quote so the manager can trace a change in current margin.
- Enforce permissions at the API. Cashiers confirm sales, kitchen and bar staff update their own tickets, and managers review quotes and proposals.

## Evaluate the assistant fairly

Give the form and the assistant the same inventory, recipes, prices, and constraints. The assistant extracts intent and asks for missing information. The calculation engine supplies the quantities, costs, and feasibility shown on screen. If the model is unavailable, retain confirmed fields and open the equivalent form. Label which method produced the result.

Try one complete request, one ambiguous request, and one infeasible request. Record interpreted constraints, clarification turns, errors, elapsed time, and measured model cost. Include cases where the form is faster. Require manager review before a proposal changes operations.

## Rehearse the three-minute demo

| Elapsed time | What the judges see |
|---|---|
| 0:00–0:30 | Enter the higher beef quote and show the affected dishes. |
| 0:30–1:30 | Accept the three orders and advance kitchen and bar tickets independently. |
| 1:30–2:05 | Check the eight containers used, the two low-stock alerts, and the updated margins. |
| 2:05–3:00 | Compare minimum-stock replenishment with the next-batch request. Change the budget from 80 to 110 Bs. |

Rehearse from the same opening snapshot twice to catch duplicate deductions. Before submission, run setup from a clean checkout, put the verified commands in the README, and capture a backup demo. Keep genuine commits throughout the event. In the AI-use declaration, describe development assistance and the manager-facing feature separately, including data sent, limitations, and human review.
