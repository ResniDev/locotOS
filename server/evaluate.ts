import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createApp, demoPins } from "./app.js";
import { openDatabase } from "./db.js";
import type { Batch,Role } from "../shared/contract.js";

type Case = {
  id:string; language:string; kind:string; messages?:string[]; quote?:string; missing?:string; contains?:string[];
  orders?:number[]; batch?:Batch; budget?:string; minimum?:boolean; candidates?:Record<string,unknown>[];
};
const readJson = (relative:string) => JSON.parse(readFileSync(new URL(relative,import.meta.url),"utf8").replace(/^\uFEFF/,""));
const cases:Case[] = readJson("../evals/cases/golden.json");
const fixture = readJson("../shared/examples/scenario.expected.json");
const flag = (name:string) => process.argv.find(arg=>arg.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const provider = flag("provider") ?? "claude";
if (provider !== "claude" && provider !== "ollama") throw new Error("Use --provider=claude or --provider=ollama");
if (provider === "claude" && !process.env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY before running the cloud evaluation");
const model = flag("model") ?? (provider === "claude" ? "claude-haiku-5-5" : "qwen2.5:7b-instruct");
const inputRate = flag("input-per-million");
const outputRate = flag("output-per-million");
const pricingSource = flag("pricing-source");
const pricingDate = flag("pricing-date");
if (provider === "claude" && (!inputRate || !outputRate || !pricingSource || !pricingDate ||
    ![inputRate,outputRate].every(rate=>Number.isFinite(Number(rate)) && Number(rate)>=0))) {
  throw new Error("Provide published --input-per-million, --output-per-million, --pricing-source, and --pricing-date");
}
process.env.AI_PROVIDERS = provider;
process.env[provider === "claude" ? "ANTHROPIC_MODEL" : "OLLAMA_MODEL"] = model;
const db = openDatabase(":memory:");
const app = createApp(db);
const cookies = new Map<Role,string>();
async function post(role:Role, path:string, body:unknown) {
  const response = await app.request("/api"+path,{
    method:"POST",headers:{"content-type":"application/json",cookie:cookies.get(role) ?? ""},body:JSON.stringify(body),
  });
  if (path === "/session" && response.ok) cookies.set(role,response.headers.get("set-cookie")!.split(";")[0]);
  const data = await response.json();
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${JSON.stringify(data)}`);
  return data;
}
const sortedBatch = (batch:Batch) => {
  const aggregate = new Map<string,number>();
  for (const line of batch) {
    const key = line.productId + "/" + line.mode;
    aggregate.set(key,(aggregate.get(key) ?? 0)+line.qty);
  }
  return [...aggregate].sort(([a],[b])=>a.localeCompare(b));
};
const readRuns = () => db.prepare<[], { latency:number; inputTokens:number; outputTokens:number; outcome:string }>("SELECT latency,inputTokens,outputTokens,outcome FROM ai_runs ORDER BY id").all();
type Answer = {
  kind:string; conversationId?:string; language?:string; missingFields?:string[]; message?:string;
  fields?:{ orderNumbers?:number[]; batch:Batch; budgetBs:string|null; endAboveMinimum:boolean };
  result?:unknown; candidates?:Record<string,unknown>[];
};
const measurements: {id:string;trial:number;elapsedMs:number;checks:Record<string,boolean>;passed:boolean;parity:boolean|null;runs:ReturnType<typeof readRuns>}[] = [];
try {
  for (const role of ["manager","cashier"] as const) await post(role,"/session",{role,pin:demoPins[role]});
  await post("manager","/quotes",fixture.quote);
  for (const sale of fixture.sales) await post("cashier","/sales",sale);
  for (let trial=1;trial<=3;trial++) {
    for (const test of cases) {
      const offset = readRuns().length;
      const start = performance.now();
      let answer:Answer = {kind:"missing"};
      if (test.quote) answer = await post("manager","/quote-capture",{text:test.quote});
      else for (const text of test.messages ?? []) answer = await post("manager","/assistant/messages",{text,conversationId:answer?.conversationId});
      const elapsedMs = Math.round(performance.now()-start);
      let parity = null;
      const checks:Record<string,boolean> = { outcome:answer.kind === test.kind };
      if (!test.quote) checks.language = answer.language === test.language;
      if (test.missing) checks.clarification = answer.missingFields?.includes(test.missing) === true;
      if (test.contains) checks.groundedValues = test.contains.every(value=>answer.message?.includes(value) === true);
      if (test.orders) checks.orders = isDeepStrictEqual([...(answer.fields?.orderNumbers ?? [])].sort(),test.orders);
      if (test.batch) checks.batch = isDeepStrictEqual(sortedBatch(answer.fields?.batch ?? []),sortedBatch(test.batch));
      if (test.budget !== undefined) checks.budget = Number(answer.fields?.budgetBs ?? Number.NaN) === Number(test.budget);
      if (test.minimum !== undefined) checks.minimum = answer.fields?.endAboveMinimum === test.minimum;
      if (test.candidates) checks.candidates = answer.candidates?.length === test.candidates.length &&
        test.candidates.every(expected=>answer.candidates!.some((candidate:Record<string,unknown>)=>Object.entries(expected).every(([name,value])=>candidate[name]===value)));
      if (answer.result && answer.fields) {
        const {batch,budgetBs,endAboveMinimum} = answer.fields;
        parity = isDeepStrictEqual(answer.result,await post("manager","/purchase-plans/calculate",{batch,budgetBs,endAboveMinimum}));
      }
      measurements.push({ id:test.id,trial,elapsedMs,checks,passed:Object.values(checks).every(Boolean),parity,runs:readRuns().slice(offset) });
      console.log(test.id,trial,measurements.at(-1)!.passed ? "pass" : "fail");
    }
  }
  const runs = readRuns();
  const p = (fraction:number) => [...measurements].sort((a,b)=>a.elapsedMs-b.elapsedMs)[Math.ceil(fraction*measurements.length)-1]?.elapsedMs;
  const inputTokens = runs.reduce((total,run)=>total+run.inputTokens,0);
  const outputTokens = runs.reduce((total,run)=>total+run.outputTokens,0);
  const metrics = {
    correct:measurements.filter(row=>row.passed).length,total:measurements.length,
    parityPass:measurements.filter(row=>row.parity===true).length,parityTotal:measurements.filter(row=>row.parity!==null).length,
    schemaFailures:runs.filter(run=>run.outcome==="schema_failure").length,
    groundingFailures:runs.filter(run=>run.outcome==="grounding_fail").length,
    p50ms:p(.50),p95ms:p(.95),inputTokens,outputTokens,
    estimatedUsd:provider === "claude" ? (inputTokens*Number(inputRate)+outputTokens*Number(outputRate))/1_000_000 : null,
  };
  const date = new Date().toISOString().slice(0,10);
  const sha = execFileSync("git",["rev-parse","--short","HEAD"],{encoding:"utf8"}).trim();
  const path = `evals/results/${date}-${sha}-${provider}-${model.replace(/[^a-z0-9.-]/gi,"-")}`;
  mkdirSync("evals/results",{recursive:true});
  writeFileSync(path+".json",JSON.stringify({date,sha,provider,model,pricingSource,pricingDate,inputRate,outputRate,metrics,measurements},null,2)+"\n");
  writeFileSync(path+".md",`# ${provider} evaluation · ${date}\n\n| Measure | Result |\n|---|---:|\n| Cases passed | ${metrics.correct}/${metrics.total} |\n| Calculator parity | ${metrics.parityPass}/${metrics.parityTotal} |\n| Schema / grounding failures | ${metrics.schemaFailures} / ${metrics.groundingFailures} |\n| p50 / p95 latency | ${metrics.p50ms} / ${metrics.p95ms} ms |\n| Estimated provider cost (USD) | ${metrics.estimatedUsd ?? "Local run"} |\n`);
  if (metrics.parityPass !== metrics.parityTotal || metrics.correct !== metrics.total) process.exitCode = 1;
} finally { db.close(); }
