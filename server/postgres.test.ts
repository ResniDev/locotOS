import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vitest";
import { createApp, demoPins } from "./app.js";
import { openEmbeddedPostgres } from "./postgres.js";
import { ledgerResponse, menuResponse, purchaseResult, saleResponse, savedProposal, ticketList, type Role } from "../shared/contract.js";

test("Postgres stores the official scenario atomically under the restricted runtime role", async () => {
  const directory = await mkdtemp(join(tmpdir(), "locotos-postgres-test-"));
  const path = join(directory, "database");
  let database = await openEmbeddedPostgres(path);
  let app = createApp(database.store, async () => ({
    provider:"test",model:"fixture",inputTokens:1,outputTokens:1,
    call:{ name:"submit_purchase_intent",input:{
      locale:"es",batch:{ fromOrders:[101,102,103] },budgetBs:"110",
      endAboveMinimum:false,keepRecipes:true,keepPrices:true,
    } },
  }));
  let dropNextSaleResponse: AbortController | undefined;
  const server = serve({
    hostname:"127.0.0.1",port:0,
    fetch:async request => {
      const response = await app.fetch(request);
      if (request.method === "POST" && new URL(request.url).pathname === "/api/sales" && response.status === 201) {
        dropNextSaleResponse?.abort();
        dropNextSaleResponse = undefined;
      }
      return response;
    },
  });
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  const base = `http://127.0.0.1:${address.port}/api`;
  const cookies = new Map<Role,string>();
  const signIn = async (role: Role) => {
    const res = await fetch(base + "/session",{
      method:"POST",headers:{ "content-type":"application/json" },body:JSON.stringify({ role,pin:demoPins[role] }),
    });
    expect(res.status).toBe(200);
    await res.body?.cancel();
    return res.headers.get("set-cookie")!.split(";")[0];
  };
  const request = async (route: string, role: Role, body?: unknown, cookie = cookies.get(role), signal?: AbortSignal) => {
    const res = await fetch(base + route, {
      method:body === undefined ? "GET" : "POST",
      headers:{ cookie:cookie ?? "","content-type":"application/json" },
      body:body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    return { status:res.status,data:await res.json() };
  };
  try {
    await expect(openEmbeddedPostgres(path)).rejects.toMatchObject({ code:"ELOCKED" });
    for (const role of Object.keys(demoPins) as Role[]) cookies.set(role,await signIn(role));
    const otherCashier = await signIn("cashier");
    const fixture = JSON.parse(await readFile(new URL("../shared/examples/scenario.expected.json",import.meta.url),"utf8"));
    const menu = async () => menuResponse.parse((await request("/menu","cashier",undefined,otherCashier)).data);
    expect((await menu()).products.map(p => p.availability.table.portions)).toEqual([17,12,22,7,48]);
    expect(await request("/quotes","manager",fixture.quote)).toMatchObject({ status:201,data:{ unitCost:56000 } });
    const results = await Promise.all(fixture.sales.map((sale: unknown,index: number) => request("/sales","cashier",sale,index % 2 ? otherCashier : undefined)));
    expect(results.map(result => result.status)).toEqual([201,201,201]);
    const [mixed] = results.map(result => saleResponse.parse(result.data));
    expect(results.map(result => result.data.total)).toEqual([208000000,216000000,80000000]);
    expect((await menu()).products.map(p => p.availability.table.portions)).toEqual([3,2,4,1,44]);
    expect((await request("/manager/summary","manager")).data.live).toMatchObject({ revenue:504000000,contribution:270250000 });
    const before = await request("/inventory/INS-01/ledger","manager");
    expect(before.data).toMatchObject({ onHand:440,reconciled:true });
    for (const [index,onHand] of (fixture.expected.onHand as number[]).entries()) {
      const supplyId = "INS-" + String(index + 1).padStart(2,"0");
      expect(ledgerResponse.parse((await request(`/inventory/${supplyId}/ledger`,"manager")).data)).toMatchObject({ onHand,reconciled:true });
    }
    const repeats = await Promise.all(Array.from({ length:10 }, () => request("/sales","cashier",fixture.sales[0])));
    for (const repeat of repeats) expect(repeat).toMatchObject({ status:200,data:{ number:mixed.number } });
    const counts = async () => (await database.store.prepare(`
      SELECT (SELECT COUNT(*) FROM sales) AS sales, (SELECT COUNT(*) FROM tickets) AS tickets,
        (SELECT COUNT(*) FROM stock_movements) AS movements
    `).get());
    const beforeFailures = await counts();
    expect(await request("/sales","cashier",{ ...fixture.sales[0],table:2 })).toMatchObject({
      status:409,data:{ error:{ code:"IDEMPOTENCY_KEY_REUSED" } },
    });
    expect(await request("/sales","cashier",{
      mode:"table",table:1,idempotencyKey:"oversell",lines:[{ productId:"PROD-01",qty:4 }],
    })).toMatchObject({ status:409,data:{ error:{ code:"INSUFFICIENT_STOCK" } } });
    expect(await counts()).toEqual(beforeFailures);

    const kitchen = mixed.tickets.find(ticket => ticket.station === "kitchen")!;
    const bar = mixed.tickets.find(ticket => ticket.station === "bar")!;
    expect(await request(`/tickets/${kitchen.id}/transition`,"bar",{ to:"in_preparation",expectedStatus:"pending" }))
      .toMatchObject({ status:403 });
    const mixedSale = async () => saleResponse.parse((await request(`/sales/by-key/${fixture.sales[0].idempotencyKey}`,"cashier")).data);
    for (const ticket of [kitchen,bar]) {
      expect((await request(`/tickets/${ticket.id}/transition`,ticket.station,{ to:"in_preparation",expectedStatus:"pending" })).status).toBe(200);
      expect((await request(`/tickets/${ticket.id}/transition`,ticket.station,{ to:"ready",expectedStatus:"in_preparation" })).status).toBe(200);
      if (ticket === kitchen) {
        const waiting = await mixedSale();
        const kitchenReadyAt = waiting.tickets.find(item => item.id === kitchen.id)?.readyAt;
        expect(waiting.status).toBe("open");
        expect(kitchenReadyAt).toEqual(expect.any(String));
        const queue = ticketList.parse((await request("/tickets?station=bar","bar")).data);
        expect(queue[0]).toMatchObject({ id:bar.id,status:"pending",peerReadyAt:kitchenReadyAt });
      }
    }
    expect(await mixedSale()).toMatchObject({ status:"ready",tickets:[
      { status:"ready",readyAt:expect.any(String) }, { status:"ready",readyAt:expect.any(String) },
    ] });
    expect(await request(`/sales/${mixed.number}/deliver`,"cashier",{})).toMatchObject({ status:200,data:{ status:"delivered" } });
    expect(await request("/inventory/INS-01/ledger","manager")).toEqual(before);

    const input = { orderNumbers:[101,102,103],budgetBs:"110",endAboveMinimum:false };
    const plan = purchaseResult.parse((await request("/purchase-plans/calculate","manager",input)).data);
    expect(plan).toMatchObject({ total:108720000,remaining:1280000 });
    expect(purchaseResult.parse((await request("/purchase-plans/calculate","manager",{ ...input,budgetBs:"80" })).data)).toMatchObject({
      total:108720000,shortfall:28720000,feasible:false,requirements:plan.requirements,
      replenishment:{ total:70160000,coversBatch:false,missing:[{ supplyId:"INS-01",short:560 },{ supplyId:"INS-11",short:1000 }] },
    });
    expect(plan.requirements.filter(line => line.toBuy > 0)).toMatchObject([
      { supplyId:"INS-01",supplierId:"PROV-01",toBuy:1620,lineCost:90720000 },
      { supplyId:"INS-11",supplierId:"PROV-06",toBuy:2500,lineCost:18000000 },
    ]);
    const answer = await request("/assistant/messages","manager",{ text:"Repite esos tres pedidos con 110 Bs." });
    expect(answer.data.result).toEqual(plan);
    const proposal = await request("/purchase-proposals","manager",{ input,method:"form",inputVersion:plan.inputVersion });
    expect(proposal.status).toBe(201);
    const { id } = proposal.data;
    const dispatchPath = `/purchase-proposals/${id}/supplier-dispatches`;
    const mark = { supplierId:"PROV-01",sent:true };
    expect(await request(dispatchPath,"manager",mark)).toMatchObject({ status:409 });
    expect(await request(`/purchase-proposals/${id}/approve`,"manager",{ inputVersion:plan.inputVersion })).toMatchObject({ data:{ status:"approved" } });
    expect(await counts()).toEqual(beforeFailures);
    expect(await request(dispatchPath,"cashier",mark)).toMatchObject({ status:403 });
    expect(await request(dispatchPath,"manager",{ ...mark,supplierId:"PROV-08" })).toMatchObject({ status:422 });
    const sent = await request(dispatchPath,"manager",mark);
    expect(sent).toMatchObject({ status:200,data:{ sent:[{ supplierId:"PROV-01" }] } });
    expect(await request(dispatchPath,"manager",mark)).toEqual(sent);
    expect(await request(dispatchPath,"manager",{ ...mark,sent:false })).toMatchObject({ data:{ sent:[] } });
    expect(await request(dispatchPath,"manager",mark)).toMatchObject({ status:200 });
    const delivery = { idempotencyKey:"receipt",lines:[{ supplyId:"INS-01",qtyReceived:1620 },{ supplyId:"INS-11",qtyReceived:2500 }] };
    for (const role of ["cashier","kitchen","bar"] as const) {
      expect(await request("/purchase-proposals",role,{ input,method:"form",inputVersion:plan.inputVersion })).toMatchObject({ status:403 });
      expect(await request(`/purchase-proposals/${id}/approve`,role,{ inputVersion:plan.inputVersion })).toMatchObject({ status:403 });
      expect(await request(`/purchase-proposals/${id}/receive`,role,delivery)).toMatchObject({ status:403 });
    }
    const receipts = await Promise.all(Array.from({ length:2 }, () => request(`/purchase-proposals/${id}/receive`,"manager",delivery)));
    expect(receipts.map(result => result.status).sort()).toEqual([200,201]);

    await database.close();
    database = await openEmbeddedPostgres(path);
    app = createApp(database.store);
    expect(await request("/session","manager")).toMatchObject({ status:200,data:{ role:"manager" } });
    expect(savedProposal.array().parse((await request("/purchase-proposals","manager")).data)[0]).toMatchObject({ id,status:"received" });
    expect(await request(dispatchPath,"manager")).toMatchObject({ data:{ sent:[{ supplierId:"PROV-01" }] } });
    expect((await request("/inventory/INS-01/ledger","manager")).data).toMatchObject({ onHand:2060,reconciled:true });
    expect((await request("/inventory/INS-11/ledger","manager")).data).toMatchObject({ onHand:3000,reconciled:true });
    for (const { supplyId,qtyReceived } of delivery.lines) {
      const ledger = ledgerResponse.parse((await request(`/inventory/${supplyId}/ledger`,"manager")).data);
      expect(ledger.movements.filter(movement => movement.kind === "receipt")).toMatchObject([{ delta:qtyReceived,refId:id }]);
    }
    expect(await request("/purchase-plans/calculate","manager",input)).toMatchObject({ data:{ total:0 } });

    const sale = { mode:"table",table:2,idempotencyKey:"lost-response",lines:[{ productId:"PROD-05",qty:1 }] };
    dropNextSaleResponse = new AbortController();
    await expect(request("/sales","cashier",sale,undefined,dropNextSaleResponse.signal)).rejects.toMatchObject({ name:"AbortError" });
    expect(await request(`/sales/by-key/${sale.idempotencyKey}`,"cashier")).toMatchObject({ status:200,data:{ number:104 } });
    expect(await request("/sales","cashier",sale)).toMatchObject({ status:200,data:{ number:104 } });
    const soda = ledgerResponse.parse((await request("/inventory/INS-12/ledger","manager")).data);
    expect(soda.movements.filter(movement => movement.refId === "104")).toMatchObject([{ delta:-1 }]);
    expect(soda.onHand).toBe(43);

    await database.close();
    const owner = await PGlite.create(path);
    try {
      const access = await owner.query<{ secured:boolean }>(`
        select bool_and(c.relrowsecurity) and count(*) = 18 as secured
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'locotos' and c.relkind = 'r'
      `);
      expect(access.rows[0].secured).toBe(true);
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const table of ["sales","supplier_dispatches"]) {
          await expect(owner.transaction(async tx => {
            await tx.exec(`set local role ${role}`);
            await tx.query(`select * from locotos.${table}`);
          })).rejects.toMatchObject({ code:"42501" });
        }
      }
      await expect(owner.transaction(async tx => {
        await tx.exec("set local role locotos_server");
        await tx.query("update locotos.sales set cost = 0");
      })).rejects.toMatchObject({ code:"42501" });
    } finally { await owner.close(); }
  } finally {
    await new Promise<void>((resolve,reject) => {
      server.close(error => error ? reject(error) : resolve());
      if ("closeAllConnections" in server) server.closeAllConnections();
    });
    await database.close();
    await rm(directory,{ recursive:true,force:true });
  }
}, 30_000);
