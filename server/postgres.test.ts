import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vitest";
import { createApp, demoPins } from "./app.js";
import { openEmbeddedPostgres } from "./postgres.js";
import { purchaseResult, saleResponse, savedProposal, type Role } from "../shared/contract.js";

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
  const cookies = new Map<Role,string>();
  const request = async (route: string, role: Role, body?: unknown) => {
    const res = await app.request("/api" + route, {
      method:body === undefined ? "GET" : "POST",
      headers:{ cookie:cookies.get(role) ?? "","content-type":"application/json" },
      body:body === undefined ? undefined : JSON.stringify(body),
    });
    return { status:res.status,data:await res.json() };
  };
  try {
    await expect(openEmbeddedPostgres(path)).rejects.toMatchObject({ code:"ELOCKED" });
    for (const [role,pin] of Object.entries(demoPins)) {
      const res = await app.request("/api/session",{ method:"POST",body:JSON.stringify({ role,pin }) });
      expect(res.status).toBe(200);
      cookies.set(role as Role,res.headers.get("set-cookie")!.split(";")[0]);
    }
    const fixture = JSON.parse(await readFile(new URL("../shared/examples/scenario.expected.json",import.meta.url),"utf8"));
    expect(await request("/quotes","manager",fixture.quote)).toMatchObject({ status:201,data:{ unitCost:56000 } });
    const results = await Promise.all(fixture.sales.map((sale: unknown) => request("/sales","cashier",sale)));
    expect(results.map(result => result.status)).toEqual([201,201,201]);
    const [mixed] = results.map(result => saleResponse.parse(result.data));
    expect((await request("/manager/summary","manager")).data.live).toMatchObject({ revenue:504000000,contribution:270250000 });
    const before = await request("/inventory/INS-01/ledger","manager");
    expect(before.data).toMatchObject({ onHand:440,reconciled:true });
    const repeats = await Promise.all(Array.from({ length:10 }, () => request("/sales","cashier",fixture.sales[0])));
    for (const repeat of repeats) expect(repeat).toMatchObject({ status:200,data:{ number:mixed.number } });
    expect(await request("/sales","cashier",{
      mode:"table",table:1,idempotencyKey:"oversell",lines:[{ productId:"PROD-01",qty:4 }],
    })).toMatchObject({ status:409,data:{ error:{ code:"INSUFFICIENT_STOCK" } } });

    const kitchen = mixed.tickets.find(ticket => ticket.station === "kitchen")!;
    expect(await request(`/tickets/${kitchen.id}/transition`,"bar",{ to:"in_preparation",expectedStatus:"pending" }))
      .toMatchObject({ status:403 });
    for (const ticket of mixed.tickets) {
      expect((await request(`/tickets/${ticket.id}/transition`,ticket.station,{ to:"in_preparation",expectedStatus:"pending" })).status).toBe(200);
      expect((await request(`/tickets/${ticket.id}/transition`,ticket.station,{ to:"ready",expectedStatus:"in_preparation" })).status).toBe(200);
    }
    expect(await request(`/sales/${mixed.number}/deliver`,"cashier",{})).toMatchObject({ status:200,data:{ status:"delivered" } });
    expect(await request("/inventory/INS-01/ledger","manager")).toEqual(before);

    const input = { orderNumbers:[101,102,103],budgetBs:"110",endAboveMinimum:false };
    const plan = purchaseResult.parse((await request("/purchase-plans/calculate","manager",input)).data);
    expect(plan).toMatchObject({ total:108720000,remaining:1280000 });
    const answer = await request("/assistant/messages","manager",{ text:"Repite esos tres pedidos con 110 Bs." });
    expect(answer.data.result).toEqual(plan);
    const proposal = await request("/purchase-proposals","manager",{ input,method:"form",inputVersion:plan.inputVersion });
    expect(proposal.status).toBe(201);
    const { id } = proposal.data;
    const dispatchPath = `/purchase-proposals/${id}/supplier-dispatches`;
    const mark = { supplierId:"PROV-01",sent:true };
    expect(await request(dispatchPath,"manager",mark)).toMatchObject({ status:409 });
    expect(await request(`/purchase-proposals/${id}/approve`,"manager",{ inputVersion:plan.inputVersion })).toMatchObject({ data:{ status:"approved" } });
    expect(await request(dispatchPath,"cashier",mark)).toMatchObject({ status:403 });
    expect(await request(dispatchPath,"manager",{ ...mark,supplierId:"PROV-08" })).toMatchObject({ status:422 });
    const sent = await request(dispatchPath,"manager",mark);
    expect(sent).toMatchObject({ status:200,data:{ sent:[{ supplierId:"PROV-01" }] } });
    expect(await request(dispatchPath,"manager",mark)).toEqual(sent);
    expect(await request(dispatchPath,"manager",{ ...mark,sent:false })).toMatchObject({ data:{ sent:[] } });
    expect(await request(dispatchPath,"manager",mark)).toMatchObject({ status:200 });
    const delivery = { idempotencyKey:"receipt",lines:[{ supplyId:"INS-01",qtyReceived:1620 },{ supplyId:"INS-11",qtyReceived:2500 }] };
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
    expect(await request("/purchase-plans/calculate","manager",input)).toMatchObject({ data:{ total:0 } });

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
    await database.close();
    await rm(directory,{ recursive:true,force:true });
  }
}, 30_000);
