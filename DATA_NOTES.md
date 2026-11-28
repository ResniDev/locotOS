# Seed and scenario conventions

The [organizer’s data pack](https://docs.google.com/document/d/101Ppich2-ihLZGy35lj7LO6UvwGwXWLHfP6CC2SGboU/edit) supplies the source rows. The [live scenario](CONTEXT.md#live-scenario) defines the order of operations for the demo.

- Keep all five products, 13 supplies, and eight suppliers with their organizer IDs. The pack’s introduction says 12 supplies, but the inventory table includes INS-13, the takeaway container.
- Keep recipe quantities in grams, milliliters, or individual units as specified. A 400 ml juice uses 500 g of oranges. Each takeaway food portion consumes one INS-13. The official order lines charge the published menu prices, so packaging contributes 6.40 Bs to batch cost and the sales total stays 504 Bs.
- Keep unit costs exact through aggregation. Five grams of locoto at 0.015 Bs/g costs 0.075 Bs. This gives the trancapecho base costs of 9.545 Bs before and 10.425 Bs after the beef quote. The pack displays these as 9.55 and 10.43 Bs.
- Import nine organizer price history rows, PH-01–PH-03 and PH-05–PH-10. Use the opening catalog price for supplies without a history row. The initial beef cost is 48 Bs/kg. Apply PH-04, the 56 Bs/kg quote, during the live scenario.
- Store PED-098–PED-100 as delivered historical orders and MER-01–MER-06 as historical waste. The opening snapshot already reflects prior activity, so importing those records creates no stock movements.
- Reserve PED-101–PED-103 for live acceptance. Start live order numbering at 101. The sample statuses in the pack describe the demo script and are replaced by the status recorded during the live workflow.
- Store reference aliases with the seed. For example, “filete” and “carne” can resolve to INS-01, and “Frigorífico” can resolve to PROV-01. An ambiguous match requires clarification.

## Expected balances after the live batch

| Supply | Unit | Opening | Used | On hand | Minimum |
|---|---|---:|---:|---:|---:|
| INS-01 | g | 2,500 | 2,060 | 440 | 1,500 |
| INS-02 | g | 5,000 | 1,560 | 3,440 | 2,000 |
| INS-03 | g | 6,000 | 2,280 | 3,720 | 2,500 |
| INS-04 | unid | 60 | 16 | 44 | 24 |
| INS-05 | g | 2,000 | 450 | 1,550 | 800 |
| INS-06 | unid | 30 | 6 | 24 | 12 |
| INS-07 | g | 2,500 | 680 | 1,820 | 1,000 |
| INS-08 | g | 2,000 | 420 | 1,580 | 800 |
| INS-09 | g | 600 | 130 | 470 | 200 |
| INS-10 | ml | 4,000 | 500 | 3,500 | 1,500 |
| INS-11 | g | 3,500 | 3,000 | 500 | 2,000 |
| INS-12 | unid | 48 | 4 | 44 | 20 |
| INS-13 | unid | 100 | 8 | 92 | 30 |
