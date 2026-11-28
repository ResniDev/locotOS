import { z } from "zod";
import { purchaseRequest, type Batch, type PurchaseResult } from "../shared/contract.js";
import { parseBs } from "../shared/money.js";
import { packagingId, products } from "../shared/seed.js";
import { stock, version, type Db } from "./db.js";

export function requirements(batch: Batch) {
  const used = new Map<string, number>();
  for (const [index, item] of batch.entries()) {
    const product = products.find(product => product.id === item.productId);
    if (!product) throw new z.ZodError([{ code: "custom", path: ["batch", index, "productId"], message: "Unknown product" }]);
    const recipe = item.mode === "takeaway" && product.station === "kitchen"
      ? [...product.recipe, { supplyId: packagingId, qty: 1 }]
      : product.recipe;
    for (const { supplyId, qty } of recipe) used.set(supplyId, (used.get(supplyId) ?? 0) + qty * item.qty);
  }
  return used;
}

export function batchFromOrders(db: Db, numbers: number[]): Batch {
  return db.transaction(() => numbers.flatMap((number, index) => {
    const sale = db.prepare<[number], { mode: Batch[number]["mode"] }>("SELECT mode FROM sales WHERE number=?").get(number);
    if (!sale) throw new z.ZodError([{ code: "custom", path: ["fromOrders",index], message: "Unknown live order" }]);
    return db.prepare<[number], { productId: string; qty: number }>("SELECT productId,qty FROM sale_lines WHERE saleNumber=? ORDER BY id").all(number)
      .map(line => ({ ...line, mode: sale.mode }));
  }))();
}

export function calculatePurchase(db: Db, input: z.input<typeof purchaseRequest>): PurchaseResult {
  const { batch, budgetBs, endAboveMinimum } = purchaseRequest.parse(input);
  const needed = requirements(batch);
  const budget = budgetBs === null ? null : parseBs(budgetBs);
  return db.transaction(() => {
    const inputVersion = version(db);
    const inventory = stock(db);
    const line = (supply: typeof inventory[number], toBuy: number) => ({
      supplyId: supply.id, needed: needed.get(supply.id) ?? 0, onHand: supply.onHand, toBuy,
      unitCost: supply.unitCost, lineCost: toBuy === 0 ? 0 : supply.unitCost === null ? null : toBuy * supply.unitCost,
      supplierId: supply.supplierId, quoteId: supply.quoteId,
    });
    const toBuy = inventory.map(s => line(s, Math.max(0, (needed.get(s.id) ?? 0) + (endAboveMinimum ? s.minimum : 0) - s.onHand)));
    const baseline = inventory.filter(s => s.onHand < s.minimum).map(s => line(s, s.minimum - s.onHand));
    const missing = inventory.flatMap(s => {
      const short = (needed.get(s.id) ?? 0) - Math.max(s.minimum, s.onHand);
      return short > 0 ? [{ supplyId: s.id, short }] : [];
    });
    const sum = (lines: typeof toBuy) => lines.some(l => l.lineCost === null) ? null : lines.reduce((total,l) => total + l.lineCost!, 0);
    const missingQuotes = toBuy.filter(l => (l.needed || l.toBuy) && l.unitCost === null);
    const total = sum(toBuy);
    const balance = total === null || budget === null ? null : budget - total;
    return {
      inputVersion, requirements: toBuy, total, budget,
      remaining: balance === null || balance < 0 ? null : balance,
      shortfall: balance === null || balance >= 0 ? null : -balance,
      feasible: !missingQuotes.length && total !== null && (balance === null || balance >= 0),
      unchangedSupplies: toBuy.filter(l => l.toBuy === 0).length,
      replenishment: { lines: baseline, total: sum(baseline), coversBatch: missing.length === 0, missing },
      warnings: missingQuotes.map(l => ({ code: "MISSING_QUOTE" as const, supplyId: l.supplyId })),
      assumptions: ["Normalized purchase units", "No freight", "No minimum pack size"],
    };
  })();
}
