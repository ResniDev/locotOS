import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp, demoPins } from "./app.js";
import { openDatabase } from "./db.js";
import { menuResponse, savedProposal } from "../shared/contract.js";
import { formatBs, normalizeQuote } from "../shared/money.js";
import { grounded, type ProviderResult } from "./ai/assistant.js";
import type { Role } from "../shared/contract.js";

const fixture = JSON.parse(readFileSync(new URL("../shared/examples/scenario.expected.json",import.meta.url),"utf8"));
const { quote, sales, expected } = fixture;
let db: ReturnType<typeof openDatabase>;
let server: ReturnType<typeof serve>;
let folder: string;
let root: string;
let cookies: Record<string,string>;
let model: (() => unknown) | undefined;
async function request(path: string, role: Role, body?: unknown) {
  const response = await fetch(root+path,{ method:body === undefined ? "GET" : "POST", headers: { cookie:cookies[role], "content-type":"application/json" },
    body:body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
beforeEach(async () => {
  model = undefined;
  folder = mkdtempSync(join(tmpdir(),"locotos-test-"));
  db = openDatabase(join(folder,"demo.sqlite"));
  root = await new Promise(resolve => {
    const provider = async ():Promise<ProviderResult> => {
      if (!model) throw new Error("Mock network offline");
      return {call:model(),provider:"test",model:"fixture",inputTokens:12,outputTokens:8};
    };
    server = serve({ fetch:createApp(db,provider).fetch, hostname:"127.0.0.1", port:0 },({port}) => resolve(`http://127.0.0.1:${port}/api`));
  });
  cookies = Object.fromEntries(await Promise.all(Object.entries(demoPins).map(async ([role,pin]) => {
    const response = await fetch(root+"/session",{method:"POST",body:JSON.stringify({role,pin})});
    expect(response.status).toBe(200);
    return [role,response.headers.get("set-cookie")!.split(";")[0]];
  })));
});
afterEach(async () => {
  await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  db.close();
  rmSync(folder,{recursive:true,force:true});
});

test("seed and exact money preserve source history and opening costs", async () => {
  expect(normalizeQuote("57.35",1000)).toBe(57350);
  expect(formatBs(9545000)).toBe("9.55");
  expect(db.prepare("SELECT COUNT(*) FROM suppliers").pluck().get()).toBe(8);
  expect(db.prepare("SELECT COUNT(*) FROM quotes WHERE id LIKE 'PH-%'").pluck().get()).toBe(9);
  expect(db.prepare("SELECT COUNT(*) FROM historical_waste").pluck().get()).toBe(6);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(0);
  const { data } = await request("/manager/summary","manager");
  expect(data.historicalOrders.map((order: { id:string }) => order.id)).toEqual(["PED-098","PED-099","PED-100"]);
  expect(data.live.revenue).toBe(0);
  expect(data.margins.map((m: { currentCost:number }) => m.currentCost)).toEqual(expected.beforeCosts);
});

test("demo sessions and role guards survive reopening the database", async () => {
  const reopened = openDatabase(join(folder,"demo.sqlite"));
  try {
    const app = createApp(reopened);
    const credential = { cookie:cookies.cashier };
    const current = await app.request("/api/session",{ headers:credential });
    expect(await current.json()).toEqual({ role:"cashier" });
    expect((await app.request("/api/tickets?station=kitchen",{ headers:credential })).status).toBe(403);

    const rotation = await app.request("/api/session",{
      method:"POST", headers:credential, body:JSON.stringify({ role:"manager",pin:demoPins.manager }),
    });
    expect(rotation.status).toBe(200);
    expect((await app.request("/api/session",{ headers:credential })).status).toBe(401);
    const replacement = rotation.headers.get("set-cookie")!.split(";")[0];
    const afterRotation = await app.request("/api/session",{ headers:{ cookie:replacement } });
    expect(await afterRotation.json()).toEqual({ role:"manager" });
  } finally {
    reopened.close();
  }
});

test("official quote, sales, ledgers, and purchases agree through the HTTP API", async () => {
  const menu = async () => menuResponse.parse((await request("/menu","cashier")).data).products;
  expect((await menu()).map(product => product.availability.table.portions)).toEqual([17,12,22,7,48]);
  expect((await request("/quotes","cashier",quote)).status).toBe(403);
  expect((await request("/quotes","manager",quote)).data.unitCost).toBe(56000);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(0);
  const accepted = await Promise.all(sales.map((sale: unknown) => request("/sales","cashier",sale)));
  expect(accepted.map(res => res.status)).toEqual([201,201,201]);
  expect(accepted.map(res => res.data.total)).toEqual([208000000,216000000,80000000]);
  expect((await menu()).map(product => product.availability.table.portions)).toEqual([3,2,4,1,44]);
  const numbers = accepted.map(res => res.data.number);
  expect([...numbers].sort()).toEqual([101,102,103]);
  const { data } = await request("/manager/summary","manager");
  expect(data.live.revenue).toBe(expected.revenue);
  expect(data.live.contribution).toBe(expected.contribution);
  expect(data.live.revenue-data.previousBatchCost).toBe(expected.previousContribution);
  expect(data.packagingCost).toBe(expected.packagingCost);
  expect(data.margins.map((m: { currentCost:number }) => m.currentCost)).toEqual(expected.afterCosts);
  expect(data.inventory.filter((s: { onHand:number; minimum:number }) => s.onHand<s.minimum).map((s: { id:string }) => s.id)).toEqual(expected.alerts);
  expect(data.inventory.every((s: { reconciled:boolean }) => s.reconciled)).toBe(true);
  for (const [i,onHand] of expected.onHand.entries()) {
    const { data: ledger } = await request("/inventory/INS-"+String(i+1).padStart(2,"0")+"/ledger","manager");
    expect(ledger.reconciled).toBe(true);
    expect(ledger.onHand).toBe(onHand);
  }
  const versions = { orderNumbers:numbers, budgetBs:"80", endAboveMinimum:false };
  const repeat = await request("/purchase-plans/calculate","manager",versions);
  expect(repeat.data).toMatchObject({ total:expected.repeatCost,shortfall:28720000,feasible:false,unchangedSupplies:11,
    replenishment:{ total:expected.replenishmentCost,coversBatch:false,missing:[{supplyId:"INS-01",short:560},{supplyId:"INS-11",short:1000}] } });
  const withMinimum = await request("/purchase-plans/calculate","manager",{ ...versions,endAboveMinimum:true });
  expect(withMinimum.data.total).toBe(expected.minimumCost);
  const batch = sales.flatMap((sale: { mode:string; lines: object[] }) => sale.lines.map(line => ({ ...line,mode:sale.mode })));
  expect((await request("/purchase-plans/calculate","manager",{ batch,budgetBs:"80",endAboveMinimum:false })).data).toEqual(repeat.data);
  for (const budgetBs of ["0","80","110","300"]) {
    const comparison = await request("/purchase-plans/calculate","manager",{ ...versions,budgetBs });
    expect(comparison.data.requirements).toEqual(repeat.data.requirements);
    if (budgetBs === "110") expect(comparison.data).toMatchObject({ feasible:true,remaining:1280000 });
  }
  const movements = db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get();
  const repeated = await request("/sales","cashier",sales[0]);
  expect(repeated).toMatchObject({ status:200,data:{number:numbers[0]} });
  const ticket = accepted[0].data.tickets.find((t: { station:string }) => t.station==="kitchen");
  const drinks = accepted[0].data.tickets.find((t: { station:string }) => t.station==="bar");
  const move = (role:Role, id:number, expectedStatus:string, to:string) => request(`/tickets/${id}/transition`,role,{ to,expectedStatus });
  expect((await move("bar",ticket.id,"pending","in_preparation")).status).toBe(403);
  expect((await move("kitchen",ticket.id,"pending","ready")).status).toBe(409);
  expect((await move("kitchen",ticket.id,"pending","in_preparation")).status).toBe(200);
  expect((await move("kitchen",ticket.id,"pending","in_preparation")).status).toBe(200);
  expect((await move("kitchen",ticket.id,"in_preparation","ready")).status).toBe(200);
  expect((await move("kitchen",ticket.id,"ready","in_preparation")).status).toBe(200);
  expect(db.prepare("SELECT readyAt FROM tickets WHERE id=?").pluck().get(ticket.id)).toBeNull();
  expect((await move("kitchen",ticket.id,"in_preparation","ready")).status).toBe(200);
  const deliver = () => request(`/sales/${numbers[0]}/deliver`,"cashier",{});
  expect((await deliver()).data.error.code).toBe("INVALID_TRANSITION");
  await move("bar",drinks.id,"pending","in_preparation");
  await move("bar",drinks.id,"in_preparation","ready");
  expect((await request("/sales/by-key/"+sales[0].idempotencyKey,"cashier")).data.status).toBe("ready");
  expect((await deliver()).data.status).toBe("delivered");
  expect((await request("/tickets?station=kitchen","kitchen")).data.map((t: { id:number }) => t.id)).not.toContain(ticket.id);
  expect((await move("kitchen",ticket.id,"ready","in_preparation")).status).toBe(409);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(movements);
  expect((await request("/quotes","manager",{ ...quote,price:"58" })).status).toBe(201);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(movements);
  expect((await request("/manager/summary","manager")).data.live.contribution).toBe(expected.contribution);
  db.prepare("INSERT INTO stock_movements (supplyId,delta,kind,refType,refId,actorRole,at) VALUES ('INS-01',-140,'sale','sale',?,'cashier',?)").run(String(numbers[0]),new Date().toISOString());
  expect((await request("/inventory/INS-01/ledger","manager")).data.reconciled).toBe(false);
  expect((await request("/manager/summary","manager")).data.inventory.find((s: { id:string }) => s.id === "INS-01").reconciled).toBe(false);
  const restarted = openDatabase(join(folder,"demo.sqlite"));
  expect(restarted.prepare("SELECT COUNT(*) FROM sales").pluck().get()).toBe(3);
  restarted.close();
});

test("menu availability considers eggs and takeaway containers", async () => {
  db.prepare("UPDATE inventory_snapshot SET qty = ? WHERE supplyId = ?").run(2,"INS-04");
  db.prepare("UPDATE inventory_snapshot SET qty = ? WHERE supplyId = ?").run(1,"INS-13");
  const [classic] = menuResponse.parse((await request("/menu","cashier")).data).products;
  expect(classic.availability).toEqual({
    table: { portions:2, limitingSupplyId:"INS-04", onHand:2 },
    takeaway: { portions:1, limitingSupplyId:"INS-13", onHand:1 },
  });
});

test("two cashiers compete for the last stock and a shortage rolls back", async () => {
  db.prepare("UPDATE inventory_snapshot SET qty=140 WHERE supplyId='INS-01'").run();
  const last = { mode:"table",table:1,lines:[{productId:"PROD-01",qty:1}] };
  const results = await Promise.all(["last-a","last-b"].map(idempotencyKey => request("/sales","cashier",{ ...last,idempotencyKey })));
  expect(results.map(r=>r.status).sort()).toEqual([201,409]);
  expect(results.find(result => result.status === 409)?.data.error.code).toBe("INSUFFICIENT_STOCK");
  expect(db.prepare("SELECT COUNT(*) FROM sales").pluck().get()).toBe(1);
  expect(db.prepare("SELECT COUNT(*) FROM tickets").pluck().get()).toBe(1);
  const before = db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get();
  const short = await request("/sales","cashier",{ ...last,idempotencyKey:"short",lines:[{productId:"PROD-01",qty:500}] });
  expect(short.data.error.details.length).toBeGreaterThan(1);
  expect(db.prepare("SELECT COUNT(*) FROM sales").pluck().get()).toBe(1);
  expect(db.prepare("SELECT COUNT(*) FROM tickets").pluck().get()).toBe(1);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(before);
  expect((await request("/sales","cashier",{ ...last,idempotencyKey:"table-21",table:21 })).status).toBe(422);
});

test("ten concurrent submissions with one key create one order and one set of movements", async () => {
  const sale = { mode:"table",table:1,idempotencyKey:"repeated",lines:[{productId:"PROD-01",qty:1}] };
  const results = await Promise.all(Array.from({ length:10 }, () => request("/sales","cashier",sale)));
  expect(results.map(result => result.status).sort()).toEqual([...Array(9).fill(200),201]);
  expect(new Set(results.map(result => result.data.number))).toEqual(new Set([101]));
  expect(db.prepare("SELECT COUNT(*) FROM sales").pluck().get()).toBe(1);
  expect(db.prepare("SELECT COUNT(*) FROM tickets").pluck().get()).toBe(1);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements WHERE supplyId='INS-01'").pluck().get()).toBe(1);
  expect((await request("/sales","cashier",{ ...sale,table:2 })).data.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
});


test("the lagging station sees a mixed order first until both tickets are ready", async () => {
  await request("/sales", "cashier", {
    idempotencyKey: "earlier-drinks", mode: "takeaway", lines: [{ productId: "PROD-05", qty: 1 }],
  });
  const mixed = (await request("/sales", "cashier", sales[0])).data;
  const kitchen = mixed.tickets.find((ticket: { station: string }) => ticket.station === "kitchen");
  const bar = mixed.tickets.find((ticket: { station: string }) => ticket.station === "bar");
  const ledger = await request("/inventory/INS-01/ledger", "manager");
  const barQueue = async () => (await request("/tickets?station=bar", "bar")).data;
  const markReady = async (id: number, station: "kitchen" | "bar") => {
    expect((await request(`/tickets/${id}/transition`, station, { to: "in_preparation", expectedStatus: "pending" })).status).toBe(200);
    expect((await request(`/tickets/${id}/transition`, station, { to: "ready", expectedStatus: "in_preparation" })).status).toBe(200);
  };

  expect((await barQueue())[0]).toMatchObject({ saleNumber: 101, peerReadyAt: null });
  await markReady(kitchen.id, "kitchen");
  const open = (await request("/sales/by-key/" + sales[0].idempotencyKey, "cashier")).data;
  expect(open).toMatchObject({ status: "open" });
  const kitchenReadyAt = open.tickets.find((ticket: { id: number }) => ticket.id === kitchen.id).readyAt;
  expect(kitchenReadyAt).toEqual(expect.any(String));
  expect((await barQueue())[0]).toMatchObject({
    id: bar.id, saleNumber: mixed.number, pendingAt: mixed.at, status: "pending", peerReadyAt: kitchenReadyAt,
  });

  await markReady(bar.id, "bar");
  const finished = (await request("/manager/summary", "manager")).data.sales[1];
  expect(finished).toMatchObject({ status: "ready", tickets: [
    { id: kitchen.id, readyAt: kitchenReadyAt }, { id: bar.id, readyAt: expect.any(String) },
  ] });
  expect((await barQueue())[0]).toMatchObject({ saleNumber: 101 });
  expect(await request("/inventory/INS-01/ledger", "manager")).toEqual(ledger);
});

test("assistant shares the calculator and carries confirmed fields into fallback", async () => {
  await request("/quotes","manager",quote);
  for (const sale of sales) await request("/sales","cashier",sale);
  const base = { locale:"es", batch:{fromOrders:[101,102,103]}, budgetBs:"80", endAboveMinimum:false, keepRecipes:true, keepPrices:true };
  model = () => ({name:"submit_purchase_intent",input:base});
  const ask = (text:string,conversationId?:string) => request("/assistant/messages","manager",{text,conversationId});
  const official = await ask("Repite los pedidos de hoy. Tengo 80 Bs. Puede quedar bajo el mínimo.");
  expect(official.data.kind).toBe("result");
  const form = await request("/purchase-plans/calculate","manager",{ orderNumbers:[101,102,103],budgetBs:"80",endAboveMinimum:false });
  expect(official.data.result).toEqual(form.data);
  expect(official.data.message).toBe("Para repetir los pedidos 101, 102 y 103 faltan 1.620 g de Carne de res y 2.500 g de Naranja fresca: 108,72 Bs. Con 80,00 Bs faltan 28,72 Bs. ¿Puedes aumentar el presupuesto o reducir el lote?");
  model = () => ({name:"submit_purchase_intent",input:{...base,batch:null,budgetBs:"110",endAboveMinimum:null}});
  const followUp = await ask("¿Y con 110?",official.data.conversationId);
  expect(followUp.data.result).toMatchObject({feasible:true,remaining:1280000});
  expect(followUp.data.message).toContain("Con 110,00 Bs quedan 1,28 Bs.");
  model = undefined;
  const fallback = await ask("Otra vez",official.data.conversationId);
  expect(fallback.data).toMatchObject({kind:"fallback",fields:{ orderNumbers:[101,102,103],budgetBs:"110",endAboveMinimum:false }});
  model = () => ({name:"submit_purchase_intent",input:{...base,endAboveMinimum:null}});
  const policy = await ask("Repite el almuerzo con 80 Bs");
  expect(policy.data.kind).toBe("clarification");
  expect(policy.data.message).toContain("108,72");
  expect(policy.data.message).toContain("214,44");
  model = () => ({name:"submit_purchase_intent",input:{...base,locale:"en",endAboveMinimum:null}});
  const englishPolicy = await ask("Repeat today's orders. I have Bs 80.");
  expect(englishPolicy.data).toMatchObject({kind:"clarification",language:"en",missingFields:["minimum"]});
  expect(englishPolicy.data.message).toBe("May finish below minimum: Bs 108.72. Must keep minimum: Bs 214.44. Can stock finish below its minimum?");
  model = () => ({name:"submit_purchase_intent",input:{...base,locale:"en",batch:null,budgetBs:null}});
  const englishResult = await ask("Stock can finish below its minimum.",englishPolicy.data.conversationId);
  expect(englishResult.data).toMatchObject({kind:"result",language:"en",result:form.data});
  expect(englishResult.data.message).toContain("you need 1,620 g of Carne de res and 2,500 g of Naranja fresca: Bs 108.72.");
  model = () => ({name:"submit_purchase_intent",input:{...base,budgetBs:null}});
  expect((await ask("Repite los pedidos")).data.message).toBe("¿Cuál es tu presupuesto en Bs?");
  model = () => ({name:"submit_purchase_intent",input:{...base,batch:{fromOrders:[98,99,100]}}});
  expect((await ask("Repite los pedidos de ayer")).data).toMatchObject({kind:"clarification",missingFields:["batch"],
    message:"¿Qué pedidos o productos quieres repetir? Pedidos de hoy: 101, 102 y 103. Los pedidos 98, 99 y 100 son anteriores al inventario inicial."});
  model = () => ({name:"ask_clarification",input:{locale:"en",question:"Do you have 12345 Bs?",missingFields:["budget"]}});
  expect((await ask("Repeat lunch")).data.message).toBe("What is your budget in Bs?");
  expect(grounded("Do you have 80 Bs?",["I have 80 Bs"])).toBe(true);
  model = () => ({name:"out_of_scope",input:{locale:"es",reason:"Approval"}});
  expect((await ask("Apruébalo")).data.kind).toBe("out_of_scope");
  expect(db.prepare("SELECT COUNT(*) FROM purchase_proposals").pluck().get()).toBe(0);
  expect(db.prepare("SELECT COUNT(*) FROM ai_runs WHERE outcome='grounding_fail'").pluck().get()).toBe(1);
});

test("price scenarios reproduce the margin table and never change menu prices", async () => {
  await request("/quotes","manager",quote);
  for (const sale of sales) await request("/sales","cashier",sale);
  const dishes = ["PROD-01","PROD-02","PROD-03"];
  const scenario = (body:object) => request("/pricing/scenarios","manager",body);
  expect((await request("/pricing/scenarios","cashier",{productIds:dishes,target:"keepMarginPct"})).status).toBe(403);
  const keepBs = (await scenario({productIds:dishes,target:"keepContributionBs"})).data;
  expect(keepBs.rows.map((row: { price:number }) => row.price)).toEqual([29120000,36600000,22880000]);
  expect(keepBs.rows[0].roundedPrice).toBe(29500000);
  expect(keepBs).toMatchObject({batchLoss:16480000,recovery:16480000});
  const keepPct = (await scenario({productIds:dishes,target:"keepMarginPct"})).data;
  expect(keepPct.rows.map((row: { price:number }) => formatBs(row.price))).toEqual(["30.75","38.64","24.03"]);
  expect(keepPct.rows.map((row: { marginTenthsPct:number; previousMarginTenthsPct:number }) => [row.previousMarginTenthsPct,row.marginTenthsPct]))
    .toEqual([[593,593],[560,560],[566,566]]);
  const capped = (await scenario({productIds:["PROD-03"],target:"maxIncreaseBs",maxIncreaseBs:"1"})).data;
  expect(capped).toMatchObject({recovery:6000000,batchLoss:16480000});
  expect((await scenario({productIds:["PROD-03"],target:"maxIncreaseBs"})).status).toBe(422);

  const ask = (text:string,conversationId?:string) => request("/assistant/messages","manager",{text,conversationId});
  model = () => ({name:"submit_pricing_intent",input:{locale:"es",productIds:["PROD-01"],target:null,maxIncreaseBs:null}});
  const question = await ask("Quiero mantener mi margen del silpancho clásico");
  expect(question.data).toMatchObject({kind:"clarification",missingFields:["target"]});
  expect(question.data.message).toContain("16,60 Bs por plato (precio 29,12 Bs) o 59,3% (precio 30,75 Bs)");
  model = () => ({name:"submit_pricing_intent",input:{locale:"es",productIds:[],target:"keepMarginPct",maxIncreaseBs:null}});
  const percent = await ask("El porcentaje",question.data.conversationId);
  expect(percent.data).toMatchObject({kind:"pricing",pricing:{target:"keepMarginPct",rows:[{productId:"PROD-01",price:30750877}]}});
  model = () => ({name:"submit_pricing_intent",input:{locale:"es",productIds:["PROD-03"],target:"maxIncreaseBs",maxIncreaseBs:"1"}});
  expect((await ask("Sube el trancapecho máximo 1 Bs")).data.message)
    .toContain("se recuperan 6,00 Bs de los 16,48 Bs perdidos en el lote");
  expect((await request("/menu","cashier")).data.products.map((p: { price:number }) => p.price)).toEqual([28000000,35000000,22000000,10000000,8000000]);
});

test("approval checks the version and stock increases exactly once on physical receipt", async () => {
  await request("/quotes","manager",quote);
  for (const sale of sales) await request("/sales","cashier",sale);
  const input = {orderNumbers:[101,102,103],budgetBs:"120",endAboveMinimum:false};
  async function propose() {
    const {data} = await request("/purchase-plans/calculate","manager",input);
    return request("/purchase-proposals","manager",{input,inputVersion:data.inputVersion,method:"form"});
  }
  const saved = await propose();
  expect(saved.data.status).toBe("draft");
  const path = `/purchase-proposals/${saved.data.id}`;
  const reopen = async () => {
    const response = await request("/purchase-proposals","manager");
    expect(response.status).toBe(200);
    return savedProposal.array().parse(response.data).find(proposal => proposal.id === saved.data.id);
  };
  expect(await reopen()).toMatchObject({ status:"draft",input,result:saved.data.result,method:"form" });
  expect((await request("/purchase-proposals","cashier")).status).toBe(403);
  const approve = (inputVersion:number) => request(path+"/approve","manager",{inputVersion});
  expect((await request("/quotes","manager",{...quote,price:"57"})).status).toBe(201);
  const stale = await approve(saved.data.result.inputVersion);
  expect(stale.data.error.code).toBe("STALE_INPUTS");
  expect(stale.data.error.details.result.total).toBe(110340000);
  expect(await reopen()).toMatchObject({ status:"stale",input,result:stale.data.error.details.result,previousResult:saved.data.result });
  expect((await request(path+"/receive","manager",{idempotencyKey:"early",lines:[{supplyId:"INS-01",qtyReceived:1620}]})).status).toBe(409);
  const beef = () => request("/inventory/INS-01/ledger","manager");
  expect((await approve(stale.data.error.details.result.inputVersion)).data).toMatchObject({status:"approved",approvedBy:"manager"});
  expect(await reopen()).toMatchObject({ status:"approved",input,result:stale.data.error.details.result });
  expect((await beef()).data.onHand).toBe(440);
  const delivery = {idempotencyKey:"delivery-1",lines:[{supplyId:"INS-01",qtyReceived:1600},{supplyId:"INS-11",qtyReceived:2500}]};
  const receipts = await Promise.all([request(path+"/receive","manager",delivery),request(path+"/receive","manager",delivery)]);
  expect(receipts.map(r=>r.status).sort()).toEqual([200,201]);
  expect((await request(path+"/receive","manager",{...delivery,idempotencyKey:"delivery-2"})).status).toBe(409);
  expect(await reopen()).toMatchObject({ status:"received",input,result:stale.data.error.details.result });
  const {data} = await beef();
  expect(data).toMatchObject({onHand:2040,reconciled:true});
  expect(data.movements.filter((m: {kind:string})=>m.kind==="receipt")).toHaveLength(1);
  const unrelated = await propose();
  await request("/sales","cashier",{mode:"table",table:5,idempotencyKey:"soda",lines:[{productId:"PROD-05",qty:1}]});
  expect((await request(`/purchase-proposals/${unrelated.data.id}/approve`,"manager",{inputVersion:unrelated.data.result.inputVersion})).status).toBe(200);
});

test("quote capture resolves aliases, flags suspect prices, and never applies drafts", async () => {
  const text = "Frigorífico: carne a 56 Bs/kg";
  const candidate = {
    supplierRef:"Frigorífico",supplyRef:"filete",price:"56",priceUnit:"Bs/kg",
    effectiveDate:null,confidence:0.95,sourceSpan:text,
  };
  model = () => ({name:"extract_quotes",input:{candidates:[candidate]}});
  const capture = (text:string) => request("/quote-capture","manager",{text});
  expect((await capture(text)).data).toMatchObject({
    kind:"review",candidates:[{supplierId:"PROV-01",supplyId:"INS-01",normalizedCost:56000,sourceVerified:true,
      affected:[{beforeCost:11400000,afterCost:12520000},{beforeCost:15400000,afterCost:17000000},{beforeCost:9545000,afterCost:10425000}]}],
  });
  model = () => ({name:"extract_quotes",input:{candidates:[{...candidate,price:"5.6",sourceSpan:"5.6 Bs/kg"}]}});
  expect((await capture("Frigorífico: carne a 5.6 Bs/kg")).data.candidates[0].requiresConfirmation).toBe(true);
  model = () => ({name:"extract_quotes",input:{candidates:[{...candidate,supplierRef:"Unknown",priceUnit:"Bs/arroba"}]}});
  expect((await capture("Unknown: arroba de carne a 56 Bs")).data).toMatchObject({kind:"clarification",candidates:[{supplierId:null,localUnit:true}]});
  model = undefined;
  expect((await capture(text)).data.kind).toBe("fallback");
  expect(db.prepare("SELECT COUNT(*) FROM quotes WHERE source!='seed'").pluck().get()).toBe(0);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(0);
});


test("provider chain falls back to the local model and then to the form", async () => {
  vi.stubEnv("AI_PROVIDERS","openai,ollama");
  vi.stubEnv("OPENAI_API_KEY","fixture-not-a-real-key");
  const fetchReal = globalThis.fetch;
  const providers: string[] = [];
  const localRequests: { think:boolean; format:object; options:{temperature:number}; messages:{content:string}[] }[] = [];
  let localAvailable = true;
  const spy = vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    const url = new URL(String(input));
    if (url.host === "api.openai.com") {
      providers.push("openai");
      throw new Error("Cloud connection unavailable");
    }
    if (url.host === "127.0.0.1:11434") {
      providers.push("ollama");
      if (!localAvailable) throw new Error("Local service stopped");
      const request = JSON.parse(String(init?.body)) as (typeof localRequests)[number];
      localRequests.push(request);
      const firstTurn = localRequests.length === 1;
      return Response.json({message:{content:JSON.stringify({name:"submit_purchase_intent",input:{
        locale:"es",batch:firstTurn ? {items:[{productId:"PROD-04",qty:6,mode:"table"}]} : null,budgetBs:firstTurn ? "80" : "110",
        endAboveMinimum:firstTurn ? false : null,keepRecipes:true,keepPrices:true,
      }})},prompt_eval_count:10,eval_count:14});
    }
    return fetchReal(input,init);
  });
  try {
    const app = createApp(db);
    const login = await app.request("/api/session",{method:"POST",body:JSON.stringify({role:"manager",pin:demoPins.manager})});
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const requestText = "Six juices for table service with 80 Bs. Stock can finish below minimum.";
    const send = async (text:string, conversationId?:string) => (await app.request("/api/assistant/messages",{
      method:"POST",headers:{cookie},body:JSON.stringify({text,conversationId}),
    })).json();
    const connectivity = async () => (await app.request("/api/connectivity",{headers:{cookie}})).json();
    expect(await connectivity()).toEqual({providers:["openai","ollama"],cloud:"unknown",local:"unknown"});
    const local = await send(requestText);
    expect(local).toMatchObject({kind:"result",provider:"ollama",language:"en",result:{total:0}});
    expect(localRequests[0]).toMatchObject({think:false,format:expect.any(Object),options:{temperature:0}});
    expect(localRequests[0].messages[1].content).not.toContain('"previousLanguage"');
    expect(localRequests[0].messages[1].content).toContain(`Latest manager message: ${requestText}`);
    expect(await send("110 Bs",local.conversationId)).toMatchObject({kind:"result",language:"en",fields:{budgetBs:"110",endAboveMinimum:false}});
    expect(localRequests[1].messages[1].content).toContain('"previousLanguage":"en"');
    expect(await connectivity()).toMatchObject({cloud:"unreachable",local:"reachable"});
    localAvailable = false;
    expect(await send(requestText,local.conversationId)).toMatchObject({kind:"fallback",method:"form",fields:{budgetBs:"110",endAboveMinimum:false}});
    expect(await connectivity()).toMatchObject({cloud:"unreachable",local:"unreachable"});
    expect(providers).toEqual(["openai","ollama","openai","ollama","openai","ollama"]);
  } finally {
    spy.mockRestore();
    vi.unstubAllEnvs();
  }
});

test("OpenAI tool calls drive the assistant and record the request it was sent", async () => {
  vi.stubEnv("AI_PROVIDERS","openai");
  vi.stubEnv("OPENAI_API_KEY","fixture-not-a-real-key");
  const fetchReal = globalThis.fetch;
  let sent: { headers:Headers; body:{ tool_choice:string; parallel_tool_calls:boolean; tools:{ type:string; function:{ name:string } }[] } } | undefined;
  const spy = vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    if (new URL(String(input)).host !== "api.openai.com") return fetchReal(input,init);
    sent = { headers:new Headers(init?.headers), body:JSON.parse(String(init?.body)) };
    return Response.json({ choices:[{ message:{ tool_calls:[{ function:{ name:"submit_purchase_intent", arguments:JSON.stringify({
      locale:"en",batch:{items:[{productId:"PROD-04",qty:6,mode:"table"}]},budgetBs:"80",endAboveMinimum:false,keepRecipes:true,keepPrices:true,
    }) } }] } }], usage:{ prompt_tokens:120, completion_tokens:30 } });
  });
  try {
    const app = createApp(db);
    const login = await app.request("/api/session",{method:"POST",body:JSON.stringify({role:"manager",pin:demoPins.manager})});
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const reply = await (await app.request("/api/assistant/messages",{
      method:"POST",headers:{cookie},body:JSON.stringify({text:"Six juices for table service with 80 Bs. Stock can finish below minimum."}),
    })).json();
    expect(reply).toMatchObject({kind:"result",provider:"openai",result:{total:0}});
    expect(sent?.headers.get("authorization")).toBe("Bearer fixture-not-a-real-key");
    expect(sent?.body).toMatchObject({tool_choice:"required",parallel_tool_calls:false});
    expect(sent?.body.tools.map(tool => tool.function.name)).toContain("submit_purchase_intent");
    expect(db.prepare("SELECT provider,model,inputTokens,outputTokens,outcome FROM ai_runs").all())
      .toEqual([{provider:"openai",model:"gpt-4.1-mini",inputTokens:120,outputTokens:30,outcome:"intent"}]);
  } finally {
    spy.mockRestore();
    vi.unstubAllEnvs();
  }
});
