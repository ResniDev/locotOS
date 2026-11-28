import { existsSync } from "node:fs";
import { openDatabase } from "./db.js";
import { checkpoints, restoreCheckpoint } from "./checkpoints.js";
import { storageOptions } from "./runtime-store.js";

const path = process.env.LOCOTOS_DB || "data/locotos.sqlite";
const storage = storageOptions();
const reset = process.argv.includes("--reset");
const checkpointArgs = process.argv.slice(2).filter(arg => arg === "--checkpoint" || arg.startsWith("--checkpoint="));
const checkpointName = checkpointArgs[0]?.slice("--checkpoint=".length) ?? "opening";
const checkpoint = checkpoints.find(name => name === checkpointName);
if (!checkpoint || checkpointArgs.length > 1 || (checkpointArgs.length && !reset)) {
  console.error(`Choose one reset checkpoint with --checkpoint=<name>. Available: ${checkpoints.join(", ")}`);
  process.exit(1);
}
if (reset && !process.argv.includes("--yes")) {
  console.error("Stop the server, then pass --yes to reset the demonstration database.");
  process.exit(1);
}
if (storage.url && reset) {
  console.error("Demo reset requires a local database. Choose LOCOTOS_POSTGRES_DIR or LOCOTOS_DB.");
  process.exit(1);
}

if (storage.url || storage.directory) {
  const { openEmbeddedPostgres, openSupabasePostgres } = await import("./postgres.js");
  const { store, close } = storage.url
    ? await openSupabasePostgres(storage.url)
    : await openEmbeddedPostgres(storage.directory!, reset);
  try {
    if (reset) {
      await restoreCheckpoint(store, checkpoint);
      await store.prepare("DELETE FROM demo_sessions").run();
    }
  } finally {
    await close();
  }
  console.log(reset ? `Postgres demo restored to ${checkpoint}.` : "Postgres storage ready.");
} else {
  if (reset && existsSync(path)) {
    const current = openDatabase(path);
    try {
      const wal = current.pragma("wal_checkpoint(TRUNCATE)") as { busy: number }[];
      if (wal[0].busy) throw new Error("Stop the server before resetting");
      current.transaction(() => {
        // Drop rather than empty the tables so a reset also picks up schema changes.
        for (const table of ["purchase_receipts","supplier_dispatches","purchase_proposals","ai_runs","stock_movements","tickets","sale_lines","sales","historical_orders","historical_waste","quotes","inventory_snapshot","recipe_lines","products","supplies","suppliers","demo_sessions","app_state"]) {
          current.exec("DROP TABLE IF EXISTS " + table);
        }
        current.exec("DELETE FROM sqlite_sequence");
      }).exclusive();
    } finally {
      current.close();
    }
  }
  const db = openDatabase(path);
  try {
    if (reset) {
      await restoreCheckpoint(db, checkpoint);
      db.prepare("DELETE FROM demo_sessions").run();
    }
  } finally {
    db.close();
  }
  console.log(reset ? `Demo database restored to ${checkpoint}.` : "Demo database initialized.");
}
