# AI use declaration

## Development assistance

Codex assisted with implementation, test fixtures, scenario verification, and documentation. Claude Code assisted with aligning the ticket, delivery, approval, receipt, and ledger behavior with the issue acceptance criteria, and with the matching tests. The maintainers selected the restaurant workflows and the purchase assistant, defined the API and role boundaries in the issue tracker, and chose the demo priorities. This record covers the work in the current checkout. Add other tools and contributions used by the team before submission.

## Application features

The purchase assistant extracts a batch, a budget, and a stock policy from the manager's messages. Quote capture extracts draft prices from supplier messages or images. The app validates both kinds of output before displaying them.

The deterministic purchase engine calculates quantities, costs, and feasibility. A manager reviews and approves a proposal and records physical receipt separately. A manager reviews each extracted quote in the same form used for manual entry before applying it.

The risks identified during development were fabricated values, ambiguous order references, incorrect quote units, stale inventory, and provider downtime. The application uses structured output validation, server-rendered cost comparisons, version checks at approval, and a manual fallback. [Responsible AI](RESPONSIBLE_AI.md) describes the data sent and evaluation status.

The table monitor compares sampled pixels with a fixed-camera reference in the browser. The restaurant server receives table IDs and estimated states, matches dine-in orders, and times service reminders. A staff member checks on the table and records the visit.
