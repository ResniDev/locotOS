import { existsSync } from "node:fs";
import { openDatabase } from "./db.js";

const path = process.env.LOCOTOS_DB || "data/locotos.sqlite";
if (process.argv.includes("--reset")) {
  if (!process.argv.includes("--yes")) {
    console.error("Stop the server, then pass --yes to reset the demonstration database.");
    process.exit(1);
  }
  if (existsSync(path)) {
    const current = openDatabase(path);
    try {
      const checkpoint = current.pragma("wal_checkpoint(TRUNCATE)") as { busy: number }[];
      if (checkpoint[0].busy) throw new Error("Stop the server before resetting");
      current.transaction(() => {
        // Drop rather than empty the tables so a reset also picks up schema changes.
        for (const table of ["purchase_receipts","purchase_proposals","ai_runs","stock_movements","tickets","sale_lines","sales","historical_orders","historical_waste","quotes","inventory_snapshot","recipe_lines","products","supplies","suppliers","app_state"]) {
          current.exec("DROP TABLE IF EXISTS " + table);
        }
        current.exec("DELETE FROM sqlite_sequence");
      }).exclusive();
    } finally {
      current.close();
    }
  }
}
openDatabase(path).close();
console.log("Demo database initialized.");
