import { z } from "zod";
import { pricingRequest, type PricingResult } from "../shared/contract.js";
import { parseBs } from "../shared/money.js";
import { products } from "../shared/seed.js";
import { businessDate, quoteOrder, stock } from "./db.js";
import type { Store } from "./store.js";

type RecipeLine = { supplyId:string; qty:number };
export const recipeCost = (recipe: readonly RecipeLine[], costs: Map<string,number>) =>
  recipe.reduce((sum,line) => sum + line.qty * costs.get(line.supplyId)!,0);

// "Before" is the active cost set with the most recent non-seed quote replaced by the quote it superseded.
export async function quoteCosts(db: Store) {
  const inventory = await stock(db);
  const current = new Map(inventory.map(s => [s.id,s.unitCost ?? 0]));
  const order = quoteOrder(db);
  const today = businessDate();
  const latest = await db.prepare<[string], { id: string; supplyId: string }>(`SELECT q.id,q.supplyId FROM quotes q WHERE q.source!='seed' AND q.${order}=(SELECT ${order} FROM quotes WHERE supplyId=q.supplyId AND (source='seed' OR effectiveAt<=?) ORDER BY effectiveAt DESC,${order} DESC LIMIT 1) ORDER BY q.${order} DESC LIMIT 1`).get(today);
  const previous = latest && await db.prepare<[string,string,string], { unitCost: number }>(`SELECT unitCost FROM quotes WHERE supplyId=? AND id!=? AND (source='seed' OR effectiveAt<=?) ORDER BY effectiveAt DESC,${order} DESC LIMIT 1`).get(latest.supplyId,latest.id,today);
  const before = new Map(current);
  if (latest && previous) before.set(latest.supplyId,previous.unitCost);
  return { inventory,current,before };
}

const roundingStep = 500_000;

export function pricingScenarios(db: Store, input: z.input<typeof pricingRequest>): Promise<PricingResult> {
  const { productIds, target, maxIncreaseBs } = pricingRequest.parse(input);
  return db.transaction(async () => {
    const { current,before } = await quoteCosts(db);
    const sold = new Map((await db.prepare<[], { productId:string; qty:number }>("SELECT productId,SUM(qty) qty FROM sale_lines GROUP BY productId").all())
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
