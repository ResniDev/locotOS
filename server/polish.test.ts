import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp, demoPins } from "./app.js";
import { openDatabase } from "./db.js";
import { supplies } from "../shared/seed.js";
import type { Role } from "../shared/contract.js";

const fixture = JSON.parse(readFileSync(new URL("../shared/examples/scenario.expected.json",import.meta.url),"utf8"));
const { quote, sales, expected } = fixture;
let db: ReturnType<typeof openDatabase>;
let server: ReturnType<typeof serve>;
let folder: string;
let root: string;
let cookies: Record<string,string>;
async function request(path: string, role: Role, body?: unknown) {
  const response = await fetch(root+path,{ method:body === undefined ? "GET" : "POST", headers: { cookie:cookies[role], "content-type":"application/json" },
    body:body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(),"locotos-test-"));
  db = openDatabase(join(folder,"demo.sqlite"));
  root = await new Promise(resolve => {
    server = serve({ fetch:createApp(db).fetch, hostname:"127.0.0.1", port:0 },({port}) => resolve(`http://127.0.0.1:${port}/api`));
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

type InventoryRow = { id:string; batchCoverage:number|null };

test("each supply reports how many more of the live batch it covers", async () => {
  const before = (await request("/manager/summary","manager")).data;
  expect(before.inventory.every((row: InventoryRow) => row.batchCoverage === null)).toBe(true);

  expect((await request("/quotes","manager",quote)).status).toBe(201);
  for (const sale of sales) expect((await request("/sales","cashier",sale)).status).toBe(201);
  const { data } = await request("/manager/summary","manager");
  // No receipts are recorded, so the batch consumed opening minus on hand of each supply.
  const coverage = Object.fromEntries(supplies.map((supply,i) => {
    const used = supply.opening - expected.onHand[i];
    return [supply.id,used ? Math.floor(expected.onHand[i] / used) : null];
  }));
  expect(Object.fromEntries(data.inventory.map((row: InventoryRow) => [row.id,row.batchCoverage]))).toEqual(coverage);
  expect(coverage["INS-01"]).toBe(0);
  expect(coverage["INS-12"]).toBe(11);
});

test("the batch card's contribution change is the quote's −16.48 Bs", async () => {
  expect((await request("/quotes","manager",quote)).status).toBe(201);
  for (const sale of sales) expect((await request("/sales","cashier",sale)).status).toBe(201);
  const { data } = await request("/manager/summary","manager");
  expect(data.live.revenue-data.previousBatchCost).toBe(286_730_000);
  expect(data.live.revenue-data.batchCost).toBe(270_250_000);
  expect(data.previousBatchCost-data.batchCost).toBe(-16_480_000);
});
