import { z } from "zod";
import { purchaseRequest, type Batch, type PurchaseResult } from "../shared/contract.js";
import { parseBs } from "../shared/money.js";
import { packagingId, products } from "../shared/seed.js";
import { stock, version } from "./db.js";
import type { Store } from "./store.js";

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

export function batchFromOrders(db: Store, numbers: number[]): Promise<Batch> {
  return db.transaction(async () => {
    if (!numbers.length) return [];
    const rows = await db.prepare<number[], Batch[number] & { saleNumber:number }>(`
      SELECT sl.saleNumber, sl.productId, sl.qty, s.mode FROM sale_lines sl JOIN sales s ON s.number=sl.saleNumber
      WHERE sl.saleNumber IN (${numbers.map(() => "?").join(",")}) ORDER BY sl.id
    `).all(...numbers);
    const byNumber = new Map<number,Batch>();
    for (const { saleNumber, ...line } of rows) {
      const lines = byNumber.get(saleNumber) ?? [];
      lines.push(line);
      byNumber.set(saleNumber,lines);
    }
    return numbers.flatMap((number,index) => {
      const lines = byNumber.get(number);
      if (!lines) throw new z.ZodError([{ code:"custom",path:["fromOrders",index],message:"Unknown live order" }]);
      return lines;
    });
  })();
}

export function calculatePurchase(db: Store, input: z.input<typeof purchaseRequest>): Promise<PurchaseResult> {
  const { batch, budgetBs, endAboveMinimum } = purchaseRequest.parse(input);
  const needed = requirements(batch);
  const budget = budgetBs === null ? null : parseBs(budgetBs);
  return db.transaction(async () => {
    const inputVersion = await version(db);
    const inventory = await stock(db);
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
