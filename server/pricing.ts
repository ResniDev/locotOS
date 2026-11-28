import { z } from "zod";
import { pricingRequest, type PricingResult } from "../shared/contract.js";
import { parseBs } from "../shared/money.js";
import { products } from "../shared/seed.js";
import { stock, type Db } from "./db.js";

type RecipeLine = { supplyId:string; qty:number };
export const recipeCost = (recipe: readonly RecipeLine[], costs: Map<string,number>) =>
  recipe.reduce((sum,line) => sum + line.qty * costs.get(line.supplyId)!,0);

// "Before" is the active cost set with the most recent non-seed quote replaced by the quote it superseded.
export function quoteCosts(db: Db) {
  const inventory = stock(db);
  const current = new Map(inventory.map(s => [s.id,s.unitCost ?? 0]));
  const latest = db.prepare<[], { id: string; supplyId: string; unitCost: number }>("SELECT q.id,q.supplyId,q.unitCost FROM quotes q WHERE q.source!='seed' AND q.rowid=(SELECT rowid FROM quotes WHERE supplyId=q.supplyId AND (source='seed' OR effectiveAt<=date('now','-4 hours')) ORDER BY effectiveAt DESC,rowid DESC LIMIT 1) ORDER BY q.rowid DESC LIMIT 1").get();
  const previous = latest && db.prepare<[string,string], { unitCost: number }>("SELECT unitCost FROM quotes WHERE supplyId=? AND rowid!=(SELECT rowid FROM quotes WHERE id=?) AND (source='seed' OR effectiveAt<=date('now','-4 hours')) ORDER BY effectiveAt DESC,rowid DESC LIMIT 1").get(latest.supplyId,latest.id);
  const before = new Map(current);
  if (latest && previous) before.set(latest.supplyId,previous.unitCost);
  return { inventory,current,before };
}

const roundingStep = 500_000;

export function pricingScenarios(db: Db, input: z.input<typeof pricingRequest>): PricingResult {
  const { productIds, target, maxIncreaseBs } = pricingRequest.parse(input);
  return db.transaction(() => {
    const { current,before } = quoteCosts(db);
    const sold = new Map(db.prepare<[], { productId:string; qty:number }>("SELECT productId,SUM(qty) qty FROM sale_lines GROUP BY productId").all()
      .map(row => [row.productId,row.qty]));
    const batchLoss = products.reduce((sum,product) =>
      sum + (sold.get(product.id) ?? 0) * (recipeCost(product.recipe,current) - recipeCost(product.recipe,before)),0);
    const rows = productIds.map((productId,index) => {
      const product = products.find(p => p.id === productId);
      if (!product) throw new z.ZodError([{ code:"custom",path:["productIds",index],message:"Unknown product" }]);
      const previousCost = recipeCost(product.recipe,before);
      const cost = recipeCost(product.recipe,current);
      const price = target === "keepContributionBs" ? product.price + cost - previousCost
        : target === "keepMarginPct" ? Math.round(cost * product.price / previousCost)
        : product.price + parseBs(maxIncreaseBs!);
      const qty = sold.get(product.id) ?? 0;
      return {
        productId,currentPrice:product.price,previousCost,cost,price,
        // Rounding goes up so the rounded price still meets the target.
        roundedPrice:Math.ceil(price / roundingStep) * roundingStep,
        contribution:price - cost,
        marginTenthsPct:Math.round((price - cost) * 1000 / price),
        previousContribution:product.price - previousCost,
        previousMarginTenthsPct:Math.round((product.price - previousCost) * 1000 / product.price),
        soldInBatch:qty, recovery:qty * (price - product.price),
      };
    });
    return {
      target,rows,batchLoss,recovery:rows.reduce((sum,row) => sum + row.recovery,0),
      assumptions:["Advisory only: menu prices stay unchanged","Recovery uses the dishes sold in today's live orders","Rounded prices go up to the next 0.50 Bs"],
    };
  })();
}
