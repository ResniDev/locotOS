import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";
import { role as stationRole, purchaseResult, savedProposal } from "../shared/contract.js";
import type { ProviderResult } from "./ai/assistant.js";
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
  cookies = Object.fromEntries(await Promise.all(stationRole.options.map(async (role) => {
    const response = await fetch(root+"/session",{method:"POST",body:JSON.stringify({role})});
    expect(response.status).toBe(200);
    return [role,response.headers.get("set-cookie")!.split(";")[0]];
  })));
});
afterEach(async () => {
  await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  db.close();
  rmSync(folder,{recursive:true,force:true});
});

const repeatBatch = { orderNumbers: [101, 102, 103], budgetBs: "110", endAboveMinimum: false };
const fullDelivery = {
  idempotencyKey: "full-delivery",
  lines: [{ supplyId: "INS-01", qtyReceived: 1620 }, { supplyId: "INS-11", qtyReceived: 2500 }],
};

async function acceptScenarioSales() {
  for (const [index, sale] of sales.entries()) {
    const accepted = await request("/sales", "cashier", sale);
    expect(accepted.status).toBe(201);
    expect(accepted.data.number).toBe(101 + index);
  }
}

async function preparePurchaseScenario() {
  expect((await request("/quotes", "manager", quote)).status).toBe(201);
  await acceptScenarioSales();
}

async function calculate(input: unknown) {
  const response = await request("/purchase-plans/calculate", "manager", input);
  expect(response.status).toBe(200);
  return purchaseResult.parse(response.data);
}

async function approveRepeatPurchase() {
  const { inputVersion } = await calculate(repeatBatch);
  const draft = await request("/purchase-proposals", "manager", { input: repeatBatch, inputVersion, method: "form" });
  expect(draft.status).toBe(201);
  const path = `/purchase-proposals/${draft.data.id}`;
  const approved = await request(`${path}/approve`, "manager", { inputVersion });
  expect(approved.status).toBe(200);
  expect(approved.data).toMatchObject({ id: draft.data.id, status: "approved" });
  return { id: draft.data.id as string, path };
}

test("#2 recovers a committed sale by key after dropping the POST response body", async () => {
  const sale = sales[0];
  const response = await fetch(`${root}/sales`, {
    method: "POST", headers: { cookie: cookies.cashier, "content-type": "application/json" },
    body: JSON.stringify(sale),
  });
  expect(response.status).toBe(201);
  await response.body!.cancel();

  const committed = await request("/sales", "cashier");
  expect(committed.status).toBe(200);
  expect(committed.data).toMatchObject([{ number: 101, total: 208_000_000, lines: sale.lines }]);
  const movements = () => db.prepare("SELECT supplyId, delta, refId FROM stock_movements ORDER BY supplyId").all();
  const committedMovements = await movements();
  expect(committedMovements).toHaveLength(10);
  expect(committedMovements).toContainEqual({ supplyId: "INS-01", delta: -840, refId: "101" });

  const recovered = await request(`/sales/by-key/${sale.idempotencyKey}`, "cashier");
  expect(recovered).toEqual({ status: 200, data: committed.data[0] });
  expect(await request("/sales", "cashier")).toEqual(committed);
  expect(await movements()).toEqual(committedMovements);
  const ledger = await request("/inventory/INS-01/ledger", "manager");
  expect(ledger.status).toBe(200);
  expect(ledger.data).toMatchObject({ onHand: 1660, reconciled: true });
});

test("#3 routes the exact PED-101 through PED-103 lines to each station", async () => {
  await acceptScenarioSales();
  const classic = "Silpancho Clásico Cochabambino";
  const trancapecho = "Trancapecho";
  const juice = "Jugo de Naranja Natural (400 ml)";
  const soda = "Soda Personal (500 ml)";
  const kitchen = await request("/tickets?station=kitchen", "kitchen");
  const bar = await request("/tickets?station=bar", "bar");
  expect(kitchen.status).toBe(200);
  expect(bar.status).toBe(200);
  const ticketLines = (tickets: { saleNumber: number; lines: { name: string; qty: number }[] }[]) =>
    tickets.map(({ saleNumber, lines }) => ({ saleNumber, lines }));

  expect(ticketLines(kitchen.data)).toEqual([
    { saleNumber: 101, lines: [{ name: classic, qty: 6 }] },
    { saleNumber: 102, lines: [{ name: classic, qty: 4 }, { name: trancapecho, qty: 4 }] },
    { saleNumber: 103, lines: [{ name: trancapecho, qty: 2 }] },
  ]);
  expect(ticketLines(bar.data)).toEqual([
    { saleNumber: 101, lines: [{ name: juice, qty: 4 }] },
    { saleNumber: 102, lines: [{ name: soda, qty: 2 }] },
    { saleNumber: 103, lines: [{ name: juice, qty: 2 }, { name: soda, qty: 2 }] },
  ]);
});

test("#3 creates only a bar ticket for a drinks-only order", async () => {
  const accepted = await request("/sales", "cashier", {
    idempotencyKey: "drinks-only", mode: "takeaway", lines: [{ productId: "PROD-05", qty: 2 }],
  });
  expect(accepted.status).toBe(201);
  expect(accepted.data.tickets).toMatchObject([{ station: "bar" }]);
  expect(await request("/tickets?station=kitchen", "kitchen")).toEqual({ status: 200, data: [] });
  const bar = await request("/tickets?station=bar", "bar");
  expect(bar.status).toBe(200);
  expect(bar.data).toMatchObject([
    { saleNumber: accepted.data.number, lines: [{ name: "Soda Personal (500 ml)", qty: 2 }] },
  ]);
});

test.each(["kitchen", "bar"] as const)("#4 rejects supplier quotes from the %s role", async station => {
  const response = await request("/quotes", station, quote);
  expect(response.status).toBe(403);
  expect(response.data.error.code).toBe("FORBIDDEN_ROLE");
});

test("#5 uses the updated version and stock after a sale between calculations", async () => {
  expect((await request("/quotes", "manager", quote)).status).toBe(201);
  const input = {
    batch: [{ productId: "PROD-01", qty: 16, mode: "table" }], budgetBs: "110", endAboveMinimum: false,
  };
  const before = await calculate(input);
  expect(before.total).toBe(0);

  const sale = await request("/sales", "cashier", sales[0]);
  expect(sale.status).toBe(201);
  const after = await calculate(input);
  expect(after.inputVersion).toBeGreaterThan(before.inputVersion);
  expect(after.inputVersion).toBe(sale.data.stateVersion);
  expect(after.requirements.filter(line => line.toBuy > 0)).toMatchObject([
    { supplyId: "INS-01", needed: 2240, onHand: 1660, toBuy: 580, lineCost: 32_480_000 },
  ]);
  expect(after.total).toBe(32_480_000);
});

test.each([
  { label: "an unknown product", productId: "PROD-999", qty: 1, field: "productId" },
  { label: "a zero quantity", productId: "PROD-01", qty: 0, field: "qty" },
  { label: "a negative quantity", productId: "PROD-01", qty: -1, field: "qty" },
])("#5 flags $label at its batch field path", async ({ productId, qty, field }) => {
  const response = await request("/purchase-plans/calculate", "manager", {
    batch: [{ productId: "PROD-04", qty: 1, mode: "table" }, { productId, qty, mode: "table" }],
    budgetBs: "110", endAboveMinimum: false,
  });
  expect(response.status).toBe(422);
  expect(response.data.error).toMatchObject({ code: "VALIDATION", details: [{ path: ["batch", 1, field] }] });
});

test("#5 keeps purchase itemization and cost fixed across budgets from 0 to 300 Bs", async () => {
  await preparePurchaseScenario();
  const reference = await calculate(repeatBatch);
  expect(reference.total).toBe(expected.repeatCost);
  for (const budgetBs of ["0", "25", "80", "108.71", "108.72", "110", "150", "200", "300"]) {
    const result = await calculate({ ...repeatBatch, budgetBs });
    const budget = Math.round(Number(budgetBs) * 1_000_000);
    const balance = budget - expected.repeatCost;
    expect(result, `${budgetBs} Bs budget`).toMatchObject({
      inputVersion: reference.inputVersion, requirements: reference.requirements, total: expected.repeatCost,
      replenishment: reference.replenishment, budget, feasible: balance >= 0,
      remaining: balance >= 0 ? balance : null, shortfall: balance < 0 ? -balance : null,
    });
  }
});

test("#6 a full approved delivery covers the same batch with 0 Bs to buy", async () => {
  await preparePurchaseScenario();
  const before = await calculate(repeatBatch);
  expect(before.total).toBe(expected.repeatCost);
  const { path } = await approveRepeatPurchase();
  expect(await calculate(repeatBatch)).toEqual(before);

  const receipt = await request(`${path}/receive`, "manager", fullDelivery);
  expect(receipt.status).toBe(201);
  expect(receipt.data.lines).toEqual(fullDelivery.lines);
  const after = await calculate(repeatBatch);
  expect(after).toMatchObject({ total: 0, feasible: true });
  expect(after.requirements.filter(line => line.toBuy > 0)).toEqual([]);
});

test("#12 records exactly one receipt movement per delivered supply, including oranges", async () => {
  await preparePurchaseScenario();
  const { id, path } = await approveRepeatPurchase();
  expect((await request(`${path}/receive`, "manager", fullDelivery)).status).toBe(201);
  expect((await request(`${path}/receive`, "manager", fullDelivery)).status).toBe(200);
  expect(await db.prepare("SELECT supplyId FROM stock_movements WHERE kind='receipt' ORDER BY supplyId").pluck().all())
    .toEqual(["INS-01", "INS-11"]);

  for (const { supplyId, qtyReceived, onHand } of [
    { supplyId: "INS-01", qtyReceived: 1620, onHand: 2060 },
    { supplyId: "INS-11", qtyReceived: 2500, onHand: 3000 },
  ]) {
    const ledger = await request(`/inventory/${supplyId}/ledger`, "manager");
    expect(ledger.status).toBe(200);
    expect(ledger.data).toMatchObject({ onHand, reconciled: true });
    expect(ledger.data.movements.filter((movement: { kind: string }) => movement.kind === "receipt")).toMatchObject([
      { supplyId, delta: qtyReceived, refType: "proposal", refId: id, balanceAfter: onHand },
    ]);
  }
});

test("#17 approved 110 Bs proposal lines sum to 90.72 Bs for beef and 18 Bs for oranges by supplier", async () => {
  await preparePurchaseScenario();
  const { id } = await approveRepeatPurchase();
  const response = await request("/purchase-proposals", "manager");
  expect(response.status).toBe(200);
  const proposal = savedProposal.array().parse(response.data).find(proposal => proposal.id === id);
  expect(proposal).toMatchObject({ status: "approved", input: repeatBatch });

  const supplierTotals = new Map<string, number>();
  for (const line of proposal!.result.requirements.filter(line => line.toBuy > 0)) {
    expect(line.lineCost).not.toBeNull();
    supplierTotals.set(line.supplierId, (supplierTotals.get(line.supplierId) ?? 0) + line.lineCost!);
  }
  expect(supplierTotals).toEqual(new Map([["PROV-01", 90_720_000], ["PROV-06", 18_000_000]]));
  expect(proposal!.result.total).toBe(108_720_000);
  expect([...supplierTotals.values()].reduce((total, cost) => total + cost, 0)).toBe(proposal!.result.total);
});

test("#18 answering Bs after the margin clarification keeps the classic's contribution", async () => {
  await preparePurchaseScenario();
  model = () => ({
    name: "submit_pricing_intent", input: { locale: "es", productIds: ["PROD-01"], target: null, maxIncreaseBs: null },
  });
  const question = await request("/assistant/messages", "manager", { text: "Quiero mantener mi margen del silpancho clásico" });
  expect(question.status).toBe(200);
  expect(question.data).toMatchObject({ kind: "clarification", missingFields: ["target"] });
  expect(question.data.message).toContain("16,60 Bs por plato (precio 29,12 Bs) o 59,3% (precio 30,75 Bs)");

  model = () => ({
    name: "submit_pricing_intent", input: { locale: "es", productIds: [], target: "keepContributionBs", maxIncreaseBs: null },
  });
  const answer = await request("/assistant/messages", "manager", { text: "En Bs", conversationId: question.data.conversationId });
  expect(answer.status).toBe(200);
  const form = await request("/pricing/scenarios", "manager", { productIds: ["PROD-01"], target: "keepContributionBs" });
  expect(form.status).toBe(200);
  expect(answer.data).toMatchObject({
    kind: "pricing", conversationId: question.data.conversationId,
    pricing: { target: "keepContributionBs", rows: [{ productId: "PROD-01", price: 29_120_000, contribution: 16_600_000 }] },
  });
  expect(answer.data.pricing).toEqual(form.data);
});
