import { z } from "zod";

export const role = z.enum(["cashier", "kitchen", "bar", "manager"]);
export const station = z.enum(["kitchen", "bar"]);
export const mode = z.enum(["table", "takeaway"]);
export const ticketStatus = z.enum(["pending", "in_preparation", "ready"]);
export const orderStatus = z.enum(["open", "ready", "delivered"]);
export const errorEnvelope = z.object({ error: z.object({
  code: z.enum(["VALIDATION","UNAUTHENTICATED","FORBIDDEN_ROLE","FORBIDDEN_STATION","INSUFFICIENT_STOCK","IDEMPOTENCY_KEY_REUSED","INVALID_TRANSITION","STALE_INPUTS","NOT_FOUND","AI_UNAVAILABLE","UNAVAILABLE","INTERNAL"]),
  message: z.string(), details: z.unknown().optional(),
}) });
export const event = z.object({
  type: z.enum(["sale.accepted","sale.delivered","ticket.updated","stock.changed","quote.applied","proposal.updated"]),
  stateVersion: z.int().nonnegative(), refId: z.string(),
});
export const signIn = z.object({ role });
export const line = z.object({ productId: z.string().min(1), qty: z.int().min(1).max(500) });
export const saleRequest = z.object({
  idempotencyKey: z.string().min(1).max(128), mode, table: z.int().min(1).max(20).optional(), lines: z.array(line).min(1).max(100),
}).refine(sale => sale.mode === "table" ? sale.table !== undefined : sale.table === undefined, { path: ["table"], message: "Table is required only for table service" });
export const transitionRequest = z.object({ to: ticketStatus, expectedStatus: ticketStatus });
export const quoteRequest = z.object({
  supplierId: z.string(), supplyId: z.string(), price: z.string().regex(/^\d{1,8}(\.\d{1,6})?$/),
  unit: z.enum(["Bs/kg","Bs/g","Bs/L","Bs/ml","Bs/unid","Bs/arroba","Bs/libra"]), effectiveAt: z.iso.date(),
  source: z.enum(["manual","assistant"]).default("manual"), rawText: z.string().max(10000).optional(), conversionConfirmed: z.literal(true).optional(),
});
export const purchaseRequest = z.object({
  batch: z.array(line.extend({ mode })).min(1).max(100),
  budgetBs: z.string().regex(/^\d{1,8}(\.\d{1,6})?$/).nullable(), endAboveMinimum: z.boolean(),
});
export const orderBatchRequest = z.object({
  orderNumbers: z.array(z.int().min(101)).min(1).max(100),
  budgetBs: purchaseRequest.shape.budgetBs,
  endAboveMinimum: z.boolean(),
});
export const planRequest = z.union([purchaseRequest,orderBatchRequest]);
export const proposalMethod = z.enum(["form","assistant","assistant-local"]);
export const proposalRequest = z.object({ input:planRequest,inputVersion:z.int().nonnegative(),method:proposalMethod });
export const approveRequest = z.object({ inputVersion:z.int().nonnegative() });
export const receiveRequest = z.object({
  idempotencyKey:z.string().min(1).max(128),
  lines:z.array(z.object({ supplyId:z.string(),qtyReceived:z.int().nonnegative().max(10_000_000) })).min(1).max(13),
});
export const dispatchRequest = z.strictObject({ supplierId:z.string().min(1), sent:z.boolean() });
export const dispatchResponse = z.strictObject({
  sent:z.array(z.strictObject({ supplierId:z.string(), sentAt:z.iso.datetime() })),
});
export type DispatchResponse = z.infer<typeof dispatchResponse>;
const amount = z.int().nonnegative().nullable();
const purchaseLine = z.object({
  supplyId:z.string(),needed:z.int().nonnegative(),onHand:z.int(),toBuy:z.int().nonnegative(),
  unitCost:amount,lineCost:amount,supplierId:z.string(),quoteId:z.string().nullable(),
});
export const purchaseResult = z.object({
  inputVersion:z.int().nonnegative(), requirements:z.array(purchaseLine), total:amount, budget:amount,
  remaining:amount,shortfall:amount, feasible:z.boolean(),unchangedSupplies:z.int().nonnegative(),
  replenishment:z.object({
    lines:z.array(purchaseLine),total:amount,coversBatch:z.boolean(),
    missing:z.array(z.object({supplyId:z.string(),short:z.int().positive()})),
  }),
  warnings:z.array(z.object({code:z.literal("MISSING_QUOTE"),supplyId:z.string()})),
  assumptions:z.array(z.string()),
});
export const saleResponse = z.object({
  number:z.int().min(101),mode,table:z.int().positive().nullable(),total:z.int().nonnegative(),cost:z.int().nonnegative(),
  stateVersion:z.int().nonnegative(),at:z.iso.datetime(),status:orderStatus,
  lines:z.array(line.extend({price:z.int().nonnegative(),cost:z.int().nonnegative()})),
  tickets:z.array(z.object({id:z.int().positive(),station,status:ticketStatus,readyAt:z.iso.datetime().nullable().optional()})),
});
export const pricingTarget = z.enum(["keepContributionBs","keepMarginPct","maxIncreaseBs"]);
export const pricingRequest = z.object({
  productIds:z.array(z.string()).min(1).max(5), target:pricingTarget,
  maxIncreaseBs:z.string().regex(/^\d{1,8}(\.\d{1,6})?$/).optional(),
}).refine(input => input.target !== "maxIncreaseBs" || input.maxIncreaseBs !== undefined, { path:["maxIncreaseBs"], message:"State the maximum increase" });
const pricingRow = z.object({
  productId:z.string(), currentPrice:z.int(), previousCost:z.int(), cost:z.int(), price:z.int(), roundedPrice:z.int(),
  contribution:z.int(), marginTenthsPct:z.int(), previousContribution:z.int(), previousMarginTenthsPct:z.int(),
  soldInBatch:z.int().nonnegative(), recovery:z.int(),
});
export const pricingResult = z.object({
  target:pricingTarget, rows:z.array(pricingRow), batchLoss:z.int(), recovery:z.int(), assumptions:z.array(z.string()),
});
export type PricingResult = z.infer<typeof pricingResult>;
// Response schemas are strict so a port of the server that adds or renames a field fails the example check.
const amountBs = z.int().nonnegative();
const portionAvailability = z.strictObject({
  portions: z.int().nonnegative(), limitingSupplyId: z.string(), onHand: z.int(),
});
export const menuResponse = z.strictObject({ products:z.array(z.strictObject({
  id:z.string(), name:z.string(), price:amountBs, station,
  recipe:z.array(z.strictObject({ supplyId:z.string(), qty:z.int().positive() })),
  availability: z.strictObject({ table: portionAvailability, takeaway: portionAvailability }),
})) });
export type MenuResponse = z.infer<typeof menuResponse>;
export const ticketList = z.array(z.strictObject({
  id:z.int().positive(), saleNumber:z.int().min(101), station, status:ticketStatus, mode, table:z.int().min(1).max(20).nullable(),
  pendingAt:z.iso.datetime(), inPreparationAt:z.iso.datetime().nullable(), readyAt:z.iso.datetime().nullable(),
  peerReadyAt:z.iso.datetime().nullable().optional(),
  lines:z.array(z.strictObject({ qty:z.int().positive(), name:z.string() })),
}));
export const transitionResponse = z.strictObject({ id:z.int().positive(), status:ticketStatus });
export const saleList = z.array(saleResponse);
export const quoteResponse = z.strictObject({
  ...quoteRequest.shape, source:z.enum(["manual","assistant"]), id:z.string(), unitCost:z.int().positive(), stateVersion:z.int().nonnegative(),
});
const stockRow = z.strictObject({
  id:z.string(), name:z.string(), unit:z.enum(["g","ml","unid"]), minimum:z.int().nonnegative(), supplierId:z.string(),
  opening:z.int().nonnegative(), onHand:z.int(), quoteId:z.string().nullable(), unitCost:z.int().positive().nullable(),
});
export const ledgerResponse = z.strictObject({
  supply:stockRow, opening:z.int().nonnegative(), onHand:z.int(), reconciled:z.boolean(),
  movements:z.array(z.strictObject({
    id:z.int().positive(), supplyId:z.string(), delta:z.int(), kind:z.enum(["sale","receipt","waste","adjustment"]),
    refType:z.enum(["sale","proposal"]), refId:z.string(), actorRole:role, at:z.iso.datetime(), balanceAfter:z.int(),
    breakdown:z.array(z.strictObject({ productId:z.string(), name:z.string(), portions:z.int().positive(), qtyPerPortion:z.int().positive() })),
  })),
  historicalWaste:z.array(z.strictObject({ id:z.string(), date:z.iso.date(), supplyId:z.string(), qty:z.int().positive() })),
});
export const proposalResponse = z.strictObject({ id:z.uuid(), result:purchaseResult, method:proposalMethod, status:z.literal("draft") });
export const savedProposal = proposalResponse.extend({
  input:planRequest,
  status:z.enum(["draft","stale","approved","received"]),
  previousResult:purchaseResult.optional(),
});
export const approveResponse = z.strictObject({ id:z.uuid(), status:z.enum(["approved","received"]), approvedAt:z.iso.datetime(), approvedBy:role });
export const receiveResponse = z.strictObject({ id:z.uuid(), at:z.iso.datetime(), lines:receiveRequest.shape.lines, created:z.boolean() });
const providerStatus = z.enum(["reachable","unreachable","unknown"]);
export const connectivityResponse = z.strictObject({ providers:z.array(z.enum(["openai","ollama"])), cloud:providerStatus, local:providerStatus });
export const assistantRequest =z.object({ conversationId: z.string().optional(), text: z.string().min(1).max(10000) });
export type Role = z.infer<typeof role>;
export type TicketStatus = z.infer<typeof ticketStatus>;
export type Batch = z.infer<typeof purchaseRequest>["batch"];
export type PurchaseResult = z.infer<typeof purchaseResult>;
export type SavedProposal = z.infer<typeof savedProposal>;
