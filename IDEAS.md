# Ideas from the Astra discussions

TURNO explored the manager's response to a price increase. PASE followed service from a guest arriving to a tray leaving the kitchen. For locotOS, the first demonstration centers on buying for another batch. The judges can watch the original three sales, change just the budget, and check the resulting advice.

| Idea | Decision | What would make it useful |
|---|---|---|
| Can we handle another lunch rush? | Selected for the MVP ([#5](https://github.com/ResniDev/locotOS/issues/5)–[#7](https://github.com/ResniDev/locotOS/issues/7)) | Repeat the same batch at budgets of 80 and 110 Bs. Feasibility changes at the calculated minimum of 108.72 Bs. |
| The last portion | P1 ([#13](https://github.com/ResniDev/locotOS/issues/13)) | Translate stock into alternative portions and show which ingredient limits each dish. |
| Keep the silpancho price fixed | P2, second assistant scenario ([#18](https://github.com/ResniDev/locotOS/issues/18)) | Clarify whether “keep my margin” means currency per dish or a percentage. With all other prices fixed, raising six future trancapechos by at most 1 Bs each recovers only 6 Bs of the 16.48 Bs loss. |
| A table is waiting | Implemented for local trial ([scope](FEATURES.md#fixed-camera-table-monitoring)) | Flag an occupied table with no open order for cashier review. Test occlusion and already-served tables while avoiding identification and video retention. |
| Check the tray | Tray-photo experiment, not scheduled | Flag one visible soda when the ticket calls for two. Measure false alarms on real trays and allow an inconclusive result when items are obscured. |
| Serve everything together | P2 ([#19](https://github.com/ResniDev/locotOS/issues/19)) | Alert staff when the kitchen finishes while drinks are pending. Measure the gap between food and drink handoff. |
| Capture a waste note | Data-entry option, not scheduled | Extract ingredient, quantity, and unit from a note. The operator reviews the fields before recording the loss. |
| Investigate unexplained waste | Later investigation | Compare theoretical use with physical counts and waste records. The six historical waste entries can suggest hypotheses for investigation. |

## Ideas added during issue planning

| Idea | Decision | What would make it useful |
|---|---|---|
| Read a supplier's WhatsApp quote | P1 ([#14](https://github.com/ResniDev/locotOS/issues/14)) | Suppliers send prices as messages or notes, not forms. Extraction is useful only if the manager sees the source text, the normalized cost, and the margin effect before applying it. |
| Trace every gram | P1 ([#12](https://github.com/ResniDev/locotOS/issues/12)) | A per-supply ledger that reconciles opening stock plus movements to the balance on hand. It exposes double deductions during rehearsal. |
| Send the order to each supplier | P1 ([#17](https://github.com/ResniDev/locotOS/issues/17)) | Group an approved proposal by supplier into a copyable message. The data pack has no supplier phone numbers, so none are invented. |
| Spanish-first, English toggle | P1 ([#16](https://github.com/ResniDev/locotOS/issues/16)) | Staff work in Spanish; English support earns bonus points. The assistant replies in the language of the request. |
| Keep advising without internet | P2 ([#15](https://github.com/ResniDev/locotOS/issues/15)) | A local model between the cloud model and the form. Worth claiming only with a measured comparison against the cloud model. |

Demand forecasting needs multiple comparable shifts. The three historical tickets come from a single day. Revisit camera or model choices once the team can test them with authorized material, actual connectivity, and the time available.
