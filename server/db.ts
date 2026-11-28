import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { historicalOrders, historicalWaste, priceHistory, products, supplies, suppliers } from "../shared/seed.js";
import type { Store } from "./store.js";

export function openDatabase(path = process.env.LOCOTOS_DB || "data/locotos.sqlite") {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS demo_sessions (tokenHash TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('cashier','kitchen','bar','manager')), expiresAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS supplies (id TEXT PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL, minimum INTEGER NOT NULL, supplierId TEXT NOT NULL REFERENCES suppliers);
    CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, station TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recipe_lines (productId TEXT REFERENCES products, supplyId TEXT REFERENCES supplies, qty INTEGER NOT NULL, PRIMARY KEY(productId,supplyId));
    CREATE TABLE IF NOT EXISTS inventory_snapshot (supplyId TEXT PRIMARY KEY REFERENCES supplies, qty INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS quotes (id TEXT PRIMARY KEY, supplyId TEXT NOT NULL REFERENCES supplies, supplierId TEXT NOT NULL REFERENCES suppliers, price TEXT NOT NULL, unit TEXT NOT NULL, unitCost INTEGER NOT NULL, effectiveAt TEXT NOT NULL, source TEXT NOT NULL, rawText TEXT);
    CREATE TABLE IF NOT EXISTS sales (number INTEGER PRIMARY KEY AUTOINCREMENT, idempotencyKey TEXT NOT NULL UNIQUE, requestHash TEXT NOT NULL, mode TEXT NOT NULL, tableNumber INTEGER, total INTEGER NOT NULL, cost INTEGER NOT NULL, stateVersion INTEGER NOT NULL, at TEXT NOT NULL, deliveredAt TEXT);
    CREATE TABLE IF NOT EXISTS sale_lines (id INTEGER PRIMARY KEY, saleNumber INTEGER NOT NULL REFERENCES sales, productId TEXT NOT NULL REFERENCES products, qty INTEGER NOT NULL, price INTEGER NOT NULL, cost INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY, saleNumber INTEGER NOT NULL REFERENCES sales, station TEXT NOT NULL, status TEXT NOT NULL, pendingAt TEXT NOT NULL, inPreparationAt TEXT, readyAt TEXT, UNIQUE(saleNumber,station));
    CREATE TABLE IF NOT EXISTS stock_movements (id INTEGER PRIMARY KEY, supplyId TEXT NOT NULL REFERENCES supplies, delta INTEGER NOT NULL, kind TEXT NOT NULL, refType TEXT NOT NULL, refId TEXT NOT NULL, actorRole TEXT NOT NULL, at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS movements_supply ON stock_movements(supplyId);
    CREATE TABLE IF NOT EXISTS historical_orders (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS historical_waste (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_proposals (id TEXT PRIMARY KEY, stateVersion INTEGER NOT NULL, method TEXT NOT NULL, data TEXT NOT NULL, approvedAt TEXT, approvedBy TEXT);
    CREATE TABLE IF NOT EXISTS supplier_dispatches (proposalId TEXT NOT NULL REFERENCES purchase_proposals, supplierId TEXT NOT NULL REFERENCES suppliers, sentAt TEXT NOT NULL, PRIMARY KEY(proposalId,supplierId));
    CREATE TABLE IF NOT EXISTS purchase_receipts (proposalId TEXT PRIMARY KEY REFERENCES purchase_proposals, idempotencyKey TEXT NOT NULL UNIQUE, lines TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_runs (id INTEGER PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, inputTokens INTEGER NOT NULL, outputTokens INTEGER NOT NULL, latency INTEGER NOT NULL, outcome TEXT NOT NULL);
  `);
  db.transaction(() => {
    if (!db.prepare("INSERT OR IGNORE INTO app_state VALUES (1,0)").run().changes) return;
    db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES ('sales',100)").run();
    for (const supplier of suppliers) db.prepare("INSERT INTO suppliers VALUES (@id,@name)").run(supplier);
    for (const supply of supplies) {
      db.prepare("INSERT INTO supplies VALUES (@id,@name,@unit,@minimum,@supplierId)").run(supply);
      db.prepare("INSERT INTO inventory_snapshot VALUES (@id,@opening)").run(supply);
      const history = priceHistory.filter(row => row.supplyId === supply.id);
      const rows = history.length ? history : [{ id: "OPEN-" + supply.id, date: "2026-11-28", unitCost: supply.unitCost }];
      for (const row of rows) {
        db.prepare("INSERT INTO quotes VALUES (?,?,?,?,?,?,?,?,NULL)").run(row.id, supply.id, supply.supplierId, String(row.unitCost / 1000000), "Bs/" + supply.unit, row.unitCost, row.date, "seed");
      }
    }
    for (const product of products) {
      db.prepare("INSERT INTO products VALUES (@id,@name,@price,@station)").run(product);
      for (const line of product.recipe) db.prepare("INSERT INTO recipe_lines VALUES (?,?,?)").run(product.id,line.supplyId,line.qty);
    }
    for (const order of historicalOrders) db.prepare("INSERT INTO historical_orders VALUES (?,?)").run(order.id,JSON.stringify(order));
    for (const waste of historicalWaste) db.prepare("INSERT INTO historical_waste VALUES (?,?)").run(waste.id,JSON.stringify(waste));
  }).immediate();
  return db;
}

export type Db = ReturnType<typeof openDatabase>;

export async function version(db: Store) {
  return (await db.prepare<[], number>("SELECT version FROM app_state WHERE id=1").pluck().get())!;
}

export async function bumpVersion(db: Store) {
  return (await db.prepare<[], number>("UPDATE app_state SET version=version+1 WHERE id=1 RETURNING version").pluck().get())!;
}

export const businessDate = () => new Date().toLocaleDateString("sv-SE",{ timeZone:"America/La_Paz" });
export const quoteOrder = (db: Store) => db.dialect === "postgres" ? "quoteOrder" : "rowid";
type Stock = Omit<typeof supplies[number], "unitCost"> & { onHand: number; quoteId: string | null; unitCost: number | null };
export function stock(db: Store) {
  const order = quoteOrder(db);
  return db.prepare<[string], Stock>(`
    SELECT s.*, inv.qty AS opening, inv.qty + COALESCE(m.delta,0) AS onHand, q.id AS quoteId, q.unitCost
    FROM supplies s JOIN inventory_snapshot inv ON inv.supplyId=s.id
    LEFT JOIN (SELECT supplyId,SUM(delta) delta FROM stock_movements GROUP BY supplyId) m ON m.supplyId=s.id
    LEFT JOIN quotes q ON q.${order}=(SELECT ${order} FROM quotes WHERE supplyId=s.id AND (source='seed' OR effectiveAt<=?) ORDER BY effectiveAt DESC,${order} DESC LIMIT 1)
    ORDER BY s.id
  `).all(businessDate());
}
