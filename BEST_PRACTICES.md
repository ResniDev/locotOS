# Engineering and demo guide

## Keep the restaurant running locally

The proposed architecture uses one laptop running a local API and SQLite, with browser views for the cashier, kitchen, bar, and manager. Serve interface assets locally. Test a loss of internet while the local network still works. Then disconnect a station from the laptop. It should show that confirmation is pending and recover the result from the API before retrying a sale.

Event Wi-Fi often isolates clients from each other, which stops tablets from reaching the laptop. Use a phone hotspot or travel router as the restaurant's local network and check device-to-device reachability on arrival. Show a QR code per role URL so a station can join quickly. The [verification issue](https://github.com/ResniDev/locotOS/issues/8) lists the device plan and the full test matrix.

## Protect each sale

- In one short transaction, check availability and record the order, lines, station tickets, and inventory movements. An idempotency key lets a client recover an accepted order after a double click or lost response. Reject the same key with a different payload.
- Have two cashiers compete for the last portion. Check availability inside the transaction and verify that exactly one sale succeeds.
- Normalize purchase costs to grams, milliliters, or units. Store quantities as integers in base units and money as integer micro-bolivianos (1 Bs = 1,000,000), so a 0.075 Bs recipe line stays exact. Round for display after aggregation. Calculate margin as (selling price − recipe cost) / selling price, displayed as a percentage. Show contribution per dish separately in Bs.
- Snapshot line prices and costs when accepting each sale. Keep the date and supplier of each quote so the manager can trace a change in current margin.
- Enforce permissions at the API. Cashiers confirm sales, kitchen and bar staff update their own tickets, and managers review quotes and proposals.

## Evaluate the assistant fairly

Give the form and the assistant the same inventory, recipes, prices, and constraints. The assistant extracts intent and asks for missing information. The calculation engine supplies the quantities, costs, and feasibility shown on screen. If the model is unavailable, retain confirmed fields and open the equivalent form. Label which method produced the result.

Keep stock and cost figures out of the model's context, since it doesn't need them. Check every number in model-written text against the manager's messages and the calculator's results. Replace text that fails the check with a fixed template and count the failures. The assistant has no tool that approves, applies, or receives anything.

Try complete, ambiguous, infeasible, and out-of-scope requests in Spanish and English. Record interpreted constraints, clarification turns, errors, elapsed time, and measured model cost. Time the same tasks by hand from the data tables. Include cases where the form is faster. Require manager review before a proposal changes operations. The [evaluation issue](https://github.com/ResniDev/locotOS/issues/9) lists the test set.

## Rehearse the three-minute demo

| Elapsed time | What the judges see |
|---|---|
| 0:00–0:20 | Paste the supplier's message, review the extracted 56 Bs/kg quote, apply it, and show the affected margins. |
| 0:20–1:20 | Two cashiers confirm orders at the same moment. Kitchen and bar advance their tickets independently. |
| 1:20–1:50 | Check the 504 Bs total, the two low-stock alerts, the beef ledger from 2,500 to 440 g, and the remaining portions. |
| 1:50–2:45 | Compare minimum-stock replenishment with the next-batch request. Change the budget from 80 to 110 Bs and approve. |
| 2:45–3:00 | Close with one impact figure and one evaluation result. |

Each beat has a fallback: the manual quote form, a demo checkpoint, or the purchase form. Rehearse from the same opening snapshot twice to catch duplicate deductions. Before submission, run setup from a clean checkout, put the verified commands in the README, and capture a backup demo. Keep genuine commits throughout the event. In the AI-use declaration, describe development assistance and the manager-facing feature separately, including data sent, limitations, and human review.
