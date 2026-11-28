# Demo rehearsal

## Device setup

- Run `npm run demo` on the manager laptop. Connect every device to the same phone hotspot or travel router. Open the printed LAN address from each device before the first run.
- Use separate browser profiles for the two cashiers. Put the kitchen and bar on separate devices and open their [role routes](README.md#run-locally). Disable sleep for the rehearsal.
- Check that the manager screen is legible from the back of the room at the chosen projector zoom. At the venue, verify that two separate devices can reach the laptop over the demo network.
- Scan the role-specific QR code from the terminal or the manager screen. The printed URL also opens directly.

## Checkpoints

Stop the server before resetting. Point `LOCOTOS_DB` at a dedicated rehearsal database if you need to preserve the current database. Each reset replaces the selected database contents and replays the scenario through the same API endpoints used by the app.

```sh
npm run demo:reset -- --yes --checkpoint=opening
npm run demo:reset -- --yes --checkpoint=after-quote
npm run demo:reset -- --yes --checkpoint=after-orders
npm run demo:reset -- --yes --checkpoint=after-service
npm run demo:reset -- --yes --checkpoint=after-approval
```

Run only the command for the state you need, then restart with `npm run demo`. The checkpoints are cumulative. `opening` loads the seed, `after-quote` applies the 56 Bs/kg beef quote, `after-orders` accepts PED-101 through PED-103, `after-service` readies their tickets, and `after-approval` approves the 110 Bs purchase proposal. Physical receipt is a separate step.

For the local Postgres demo, add `--postgres` after `--yes` and restart with `npm run demo:postgres`. Use `LOCOTOS_POSTGRES_DIR` for a separate rehearsal database.

## Verification matrix

Run each case twice on the demo devices. Record the local date, commit and any working tree changes, duration, observed values, and links for failures.

1. From `opening`, apply the beef quote, place the three orders, finish service, then check manager totals. Expect 504 Bs, 440 g beef, 500 g oranges, 92 containers, two low-stock alerts, current margins and reconciled ledgers.
2. Submit PED-101 and PED-102 simultaneously from two cashiers. Both should succeed with one deduction each.
3. With exactly 140 g of beef left, have two cashiers each try to submit one classic at the same time. Expect one acceptance and one shortage with the cart retained.
4. Force a shortage. Verify the failed order has no sale, tickets, or stock movements.
5. Double-click Confirm. Verify there is one sale.
6. Disconnect a cashier just after Confirm. Reconnect and recover the pending sale. Verify the order number stays the same and inventory moves once.
7. Try to advance a kitchen ticket while signed in as bar. Expect HTTP 403.
8. Disconnect a station for 30 seconds and reconnect. Check the stale banner and that updates resume without a reload.
9. Disconnect the router from the internet while preserving the local network. Check sales, station transitions, quote entry, and purchase form. Check that the assistant offers the form or works through a configured local model.
10. Restart the server mid-service. Check that orders, tickets, and stock persist, and record whether clients resume automatically or require another sign-in.
11. Change an active quote between proposal and approval. Expect `STALE_INPUTS` and a recalculated proposal to review.
12. Submit the same receipt twice. Stock should increase once.

### Set up the last-portion race (case 3)

Start a separate rehearsal at `opening`. At a cashier, accept one table order with one classic silpancho, ten specials and two trancapechos. The order uses `140 + 10 × 200 + 2 × 110 = 2,360 g` of beef. Open the manager's beef ledger and check for 140 g remaining. Put one classic in each cashier's cart before either cashier presses Confirm. Submit together and record both screens, the accepted order number and the closing ledger balance. If one cashier sees the sold-out badge before submitting, record that outcome and repeat the setup to exercise a server-side race.

### Demo-device results

For each run, record the date, commit, local changes, devices and network above its results. Enter pass or fail, elapsed time and what each operator saw. For a failure, link the issue or fix. A dash means the device run has no recorded result.

| Case | First run | Second run |
|---|---|---|
| 1. Full scenario and balances | — | — |
| 2. Simultaneous official orders | — | — |
| 3. Last portion | — | — |
| 4. Shortage rollback | — | — |
| 5. Double-click | — | — |
| 6. Cashier disconnect after Confirm | — | — |
| 7. Wrong station | — | — |
| 8. Station reconnect | — | — |
| 9. Internet disconnected, LAN available | — | — |
| 10. Server restart | — | — |
| 11. Quote changed before approval | — | — |
| 12. Duplicate receipt | — | — |

## Local verification log

- On 2026-11-28 using the application code at `34a1917`, the case 3 setup order returned HTTP 201 against an in-memory SQLite database and left 140 g in the beef ledger. Two signed-in cashier sessions submitted one classic each through the app's request handler. One returned HTTP 201, the other HTTP 409 with `INSUFFICIENT_STOCK`, and the ledger ended at 0 g. The device run still needs to verify the losing cashier's cart.

- 2026-11-28, base commit `d6c3585` with checkpoint and menu changes. All five checkpoint commands completed using an isolated database. The approval checkpoint contained three sales totaling 504 Bs, six ready tickets, one approved proposal, and zero receipts. The HTTP scenario suite passed.
- On the same date and revision, Chrome ran two independent cashier sessions plus kitchen, bar, and manager on one machine. The cashier accepted the three scenario orders. Manager showed 504 Bs, 440 g of beef, and two low-stock alerts. The second cashier's stock badges updated in 0.05 s after the third sale, blocked a four-portion entry when three remained, and disabled an item after it sold out. Kitchen and bar both readied PED-101 and the cashier saw the delivery action.
- A later Chrome rehearsal on the same machine used the LAN address over HTTP. The browser lost PED-101's committed response, then recovered the same sale after reload. The second cashier saw the stock change. After the server restarted, the kitchen's stale banner cleared and the signed-in station advanced the saved ticket.
- Another Chrome run reopened the approved checkpoint. The two supplier cards showed 90.72 Bs and 18.00 Bs, the copy action worked while the browser was offline, and the WhatsApp action was disabled. The sent mark survived reload on that browser. The manager recorded receipt and verified 2,060 g of beef and 3,000 g of oranges on hand.
- The browser check was repeated with an isolated Postgres database. A second manager session saw the first session's supplier sent mark. Copying still worked offline, receipt reconciled all 13 supplies, and recorded revenue remained 504 Bs. On native Postgres, two independent runtime connections raced for the last 140 g of beef. One sale committed and one returned a shortage, leaving one movement and a reconciled balance of 0 g.
- 2026-11-28, fresh clone of `b05ce00` from the published assignment branch. On the same Windows laptop, `npm run setup` installed dependencies and initialized SQLite. npm warned that Vitest excludes the installed Node 25 release. `npm run demo` built and started on a separate port with automatic LAN address selection. The five documented routes returned the app and manager sign-in succeeded. This check covered setup and startup on one machine. The full scenario and second-machine setup remain pending.
- Both full runs on the demo devices and the venue network check are pending.

## Timed runs and judge questions

For each full run, record the date, commit, driver, narrator, devices, network, elapsed time, and any checkpoint used. The target is 2:50 and the limit is 3:00. Log the two runs separately.

Draw five questions at random per developer from the [judge question bank](IMPACT.md#judge-questions). Record the question numbers and elapsed seconds for each developer. The target is under 30 seconds per answer.

Both timed runs and both judge rehearsals are pending.
