import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";
import type { ProviderResult } from "./ai/assistant.js";
import { role as stationRole, type Role } from "../shared/contract.js";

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

const effectiveDate = "2026-11-28";
function candidate(supplierRef: string, supplyRef: string, price: string, priceUnit: string, sourceSpan: string) {
  return { supplierRef,supplyRef,price,priceUnit,sourceSpan,effectiveDate,confidence:0.99 };
}
function extract(...candidates: ReturnType<typeof candidate>[]) {
  model = () => ({name:"extract_quotes",input:{candidates}});
}

test("a two-item WhatsApp message yields separate potato and egg quotes", async () => {
  const potato = "Agr\u00edcola Quillacollo: papa a 6 el kilo";
  const eggs = "Av\u00edcola Tunari: huevo a 0.90 por unidad";
  extract(
    candidate("PROV-03","INS-03","6","Bs/kg",potato),
    candidate("PROV-04","INS-04","0.90","Bs/unid",eggs),
  );

  const { status,data } = await request("/quote-capture","manager",{text:potato + ". " + eggs});
  expect(status).toBe(200);
  expect(data).toMatchObject({kind:"review",candidates:[
    {supplierId:"PROV-03",supplyId:"INS-03",normalizedCost:6000,sourceSpan:potato},
    {supplierId:"PROV-04",supplyId:"INS-04",normalizedCost:900000,sourceSpan:eggs},
  ]});
});

test.each([
  ["arroba","70",11_500,6087],
  ["libra","3",460,6522],
])("the %s conversion is previewed and requires confirmation before applying", async (unit,price,grams,normalizedCost) => {
  const text = `Agr\u00edcola Quillacollo: la ${unit} de papa a ${price} Bs`;
  const priceUnit = `Bs/${unit}`;
  extract(candidate("PROV-03","INS-03",price,priceUnit,text));
  const countQuotes = () => db.prepare("SELECT COUNT(*) FROM quotes").pluck().get();
  const before = countQuotes();

  const { data } = await request("/quote-capture","manager",{text});
  expect(data).toMatchObject({kind:"review",candidates:[{
    conversion:{grams,unit:priceUnit},normalizedCost,requiresConfirmation:true,
  }]});
  expect(countQuotes()).toBe(before);
  const draft = data.candidates[0];
  const quote = { supplierId:draft.supplierId,supplyId:draft.supplyId,price:draft.price,unit:draft.priceUnit,
    effectiveAt:draft.effectiveDate,source:"assistant",rawText:text };
  const unconfirmed = await request("/quotes","manager",quote);
  expect(unconfirmed.status).toBe(422);
  expect(unconfirmed.data.error.message).toBe("Confirm the local unit conversion");
  expect(countQuotes()).toBe(before);

  const applied = await request("/quotes","manager",{...quote,conversionConfirmed:true});
  expect(applied.status).toBe(201);
  expect(applied.data).toMatchObject({price,unit:priceUnit,unitCost:normalizedCost});
  expect(countQuotes()).toBe(Number(before) + 1);
  expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(0);
});

test("captured and manual quotes apply the same values through POST /api/quotes", async () => {
  const text = "Frigor\u00edfico del Valle: filete a 56 Bs/kg";
  extract(candidate("Frigor\u00edfico","filete","56","Bs/kg",text));
  const { data } = await request("/quote-capture","manager",{text});
  const [draft] = data.candidates;
  const captured = await request("/quotes","manager",{
    supplierId:draft.supplierId,supplyId:draft.supplyId,price:draft.price,unit:draft.priceUnit,
    effectiveAt:draft.effectiveDate,source:"assistant",rawText:text,
  });
  const manual = await request("/quotes","manager",{
    supplierId:"PROV-01",supplyId:"INS-01",price:"56",unit:"Bs/kg",effectiveAt:effectiveDate,source:"manual",
  });
  expect([captured.status,manual.status]).toEqual([201,201]);
  const stored = (id:string) => db.prepare("SELECT supplyId,supplierId,price,unit,unitCost,effectiveAt,source,rawText FROM quotes WHERE id=?").get(id);
  expect(stored(manual.data.id)).toMatchObject({source:"manual",rawText:null,unitCost:56000});
  expect(stored(captured.data.id)).toEqual({...stored(manual.data.id) as object,source:"assistant",rawText:text});
});

test("provider failure prefills independently resolved fields for manual review", async () => {
  const text = "Buenas tardes, le aviso que desde hoy el kilo de filete para silpancho est\u00e1 a 56 Bs. Saludos, Frigor\u00edfico del Valle";
  const fallback = {kind:"fallback",candidates:[],fields:{supplierId:"PROV-01",supplyId:"INS-01",price:"56",priceUnit:"Bs/kg"}};

  expect((await request("/quote-capture","manager",{text})).data).toEqual(fallback);
  model = () => ({name:"extract_quotes",input:{candidates:[{price:"invalid"}]}});
  expect((await request("/quote-capture","manager",{text})).data).toEqual(fallback);
  expect((await request("/quote-capture","manager",{text:"Proveedor Nuevo: carne"})).data.fields).toEqual({supplyId:"INS-01"});
});
