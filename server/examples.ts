import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import * as contract from "../shared/contract.js";
import { createApp, demoPins } from "./app.js";
import { openDatabase } from "./db.js";

type Example = { method:"GET"|"POST"; path:string; role:contract.Role; request?:unknown; status:number; response:unknown };
type Schemas = { request?:z.ZodType; response:z.ZodType };

// Each endpoint, the schemas its example must satisfy, and the call that produces it, in scenario order.
export const endpoints: Record<string,Schemas> = {
  "menu": { response:contract.menuResponse },
  "quote-create": { request:contract.quoteRequest, response:contract.quoteResponse },
  "sale-create": { request:contract.saleRequest, response:contract.saleResponse },
  "sale-replay": { request:contract.saleRequest, response:contract.saleResponse },
  "sale-insufficient-stock": { request:contract.saleRequest, response:contract.errorEnvelope },
  "sale-by-key": { response:contract.saleResponse },
  "sale-list": { response:contract.saleList },
  "ticket-list": { response:contract.ticketList },
  "ticket-transition": { request:contract.transitionRequest, response:contract.transitionResponse },
  "sale-deliver": { response:contract.saleResponse },
  "ledger": { response:contract.ledgerResponse },
  "purchase-calculate": { request:contract.orderBatchRequest, response:contract.purchaseResult },
  "proposal-create": { request:contract.proposalRequest, response:contract.proposalResponse },
  "proposal-approve": { request:contract.approveRequest, response:contract.approveResponse },
  "proposal-list": { response:contract.savedProposal.array() },
  "supplier-dispatch": { request:contract.dispatchRequest, response:contract.dispatchResponse },
  "supplier-dispatch-list": { response:contract.dispatchResponse },
  "proposal-receive": { request:contract.receiveRequest, response:contract.receiveResponse },
  "pricing-scenarios": { request:contract.pricingRequest, response:contract.pricingResult },
  "connectivity": { response:contract.connectivityResponse },
};

export async function collectExamples() {
  const db = openDatabase(":memory:");
  const app = createApp(db);
  const cookies = new Map<contract.Role,string>();
  for (const [role,pin] of Object.entries(demoPins) as [contract.Role,string][]) {
    const response = await app.request("/api/session",{ method:"POST",body:JSON.stringify({ role,pin }) });
    cookies.set(role,response.headers.get("set-cookie")!.split(";")[0]);
  }
  const examples: Record<string,Example> = {};
  const call = async (name:string, role:contract.Role, path:string, request?:unknown) => {
    const method = request === undefined ? "GET" : "POST";
    const response = await app.request("/api"+path,{ method,headers:{ cookie:cookies.get(role)!,"content-type":"application/json" },
      body:request === undefined ? undefined : JSON.stringify(request) });
    examples[name] = { method,path,role,request,status:response.status,response:await response.json() };
    return examples[name].response as never;
  };
  try {
    await call("menu","cashier","/menu");
    await call("quote-create","manager","/quotes",{ supplierId:"PROV-01",supplyId:"INS-01",price:"56",unit:"Bs/kg",effectiveAt:"2026-11-27" });
    const sale = { idempotencyKey:"example-101",mode:"table",table:3,lines:[{ productId:"PROD-01",qty:6 },{ productId:"PROD-04",qty:4 }] };
    const accepted: z.infer<typeof contract.saleResponse> = await call("sale-create","cashier","/sales",sale);
    await call("sale-replay","cashier","/sales",sale);
    await call("sale-insufficient-stock","cashier","/sales",{ idempotencyKey:"example-short",mode:"takeaway",lines:[{ productId:"PROD-02",qty:20 }] });
    await call("sale-by-key","cashier","/sales/by-key/example-101");
    await call("ticket-list","kitchen","/tickets?station=kitchen");
    for (const ticket of accepted.tickets) {
      await call("ticket-transition",ticket.station,`/tickets/${ticket.id}/transition`,{ to:"in_preparation",expectedStatus:"pending" });
      await call("ticket-transition",ticket.station,`/tickets/${ticket.id}/transition`,{ to:"ready",expectedStatus:"in_preparation" });
    }
    await call("sale-list","cashier","/sales");
    await call("sale-deliver","cashier",`/sales/${accepted.number}/deliver`,{});
    await call("ledger","manager","/inventory/INS-01/ledger");
    const plan = { orderNumbers:[accepted.number],budgetBs:"110",endAboveMinimum:false };
    const result: contract.PurchaseResult = await call("purchase-calculate","manager","/purchase-plans/calculate",plan);
    const proposal: { id:string } = await call("proposal-create","manager","/purchase-proposals",{ input:plan,inputVersion:result.inputVersion,method:"form" });
    await call("proposal-approve","manager",`/purchase-proposals/${proposal.id}/approve`,{ inputVersion:result.inputVersion });
    await call("proposal-list","manager","/purchase-proposals");
    const supplier = result.requirements.find(line => line.toBuy > 0)!;
    const dispatchPath = `/purchase-proposals/${proposal.id}/supplier-dispatches`;
    await call("supplier-dispatch","manager",dispatchPath,{ supplierId:supplier.supplierId,sent:true });
    await call("supplier-dispatch-list","manager",dispatchPath);
    await call("proposal-receive","manager",`/purchase-proposals/${proposal.id}/receive`,{ idempotencyKey:"example-receipt",
      lines:result.requirements.filter(line => line.toBuy).map(line => ({ supplyId:line.supplyId,qtyReceived:line.toBuy })) });
    await call("pricing-scenarios","manager","/pricing/scenarios",{ productIds:["PROD-01","PROD-03"],target:"keepMarginPct" });
    await call("connectivity","manager","/connectivity");
    return examples;
  } finally { db.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const examples = await collectExamples();
  mkdirSync("shared/examples/api",{ recursive:true });
  for (const [name,example] of Object.entries(examples)) writeFileSync(`shared/examples/api/${name}.json`,JSON.stringify(example,null,2)+"\n");
  console.log(`Wrote ${Object.keys(examples).length} examples to shared/examples/api`);
}
