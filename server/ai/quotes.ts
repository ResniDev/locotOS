import { z } from "zod";
import { isLocalQuoteUnit, localQuoteGrams, normalizeLocalQuote, normalizeQuote } from "../../shared/money.js";
import { aliases,suppliers,supplies,products } from "../../shared/seed.js";
import { stock } from "../db.js";
import type { Store } from "../store.js";
import { openai,configuredProviders,ollama,type ProviderResult } from "./assistant.js";
import { quotePrompt } from "./prompts/quote.js";

export const captureRequest = z.object({
  text:z.string().trim().max(10000).optional(),
  image:z.object({mediaType:z.enum(["image/jpeg","image/png","image/webp"]),data:z.string().max(4_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).optional(),
}).refine(input => Boolean(input.text) !== Boolean(input.image), "Supply one message or one image");
const quoteTool = z.object({ candidates:z.array(z.object({
  supplierRef:z.string().max(120).nullable(), supplyRef:z.string().max(120).nullable(),
  price:z.string().regex(/^\d{1,8}(\.\d{1,6})?$/).nullable(),
  priceUnit:z.enum(["Bs/kg","Bs/g","Bs/L","Bs/ml","Bs/unid","Bs/docena","Bs/arroba","Bs/libra"]).nullable(),
  effectiveDate:z.iso.date().nullable(), confidence:z.number().min(0).max(1),
  sourceSpan:z.string().min(1).max(2000),
})).max(20) });
const key = (value:string) => value.normalize("NFD").replace(/\p{M}/gu,"").trim().toLowerCase();
const resolve = (name:string|null, rows:{id:string;name:string}[]) => {
  if (!name) return null;
  const ref = key(name);
  const alias = Object.entries(aliases).find(([name])=>name===ref)?.[1];
  const matches = rows.filter(row => key(row.id) === ref || key(row.name) === ref || row.id === alias);
  return matches.length === 1 ? matches[0].id : null;
};
const units = {
  "Bs/kg": { base:"g",divisor:1000,unit:"Bs/g" }, "Bs/g": {base:"g",divisor:1,unit:"Bs/g"},
  "Bs/L":{base:"ml",divisor:1000,unit:"Bs/ml"}, "Bs/ml":{base:"ml",divisor:1,unit:"Bs/ml"},
  "Bs/unid":{base:"unid",divisor:1,unit:"Bs/unid"}, "Bs/docena":{base:"unid",divisor:12,unit:"Bs/unid"},
};
function fallbackFields(text: string | undefined) {
  if (!text) return {};
  const message = key(text);
  const hasRef = (ref: string) => {
    const escaped = key(ref).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,"u").test(message);
  };
  const matchingIds = (rows: {id:string;name:string}[]) => rows.filter(row =>
    hasRef(row.id) || hasRef(row.name) || Object.entries(aliases).some(([ref,id]) => id === row.id && hasRef(ref)));
  const suppliersFound = matchingIds(suppliers);
  const suppliesFound = matchingIds(supplies);
  const supplierId = suppliersFound.length === 1 ? suppliersFound[0].id : undefined;
  const supplyId = suppliesFound.length === 1 ? suppliesFound[0].id : undefined;
  // Accept only one explicitly denominated price in the source text.
  const prices = [...message.matchAll(/(?<![\d.,])(\d{1,8}(?:[.,]\d{1,6})?)\s*bs\s*\/\s*(kg|g|ml|l|unid)\b/g)];
  const kiloPrices = [...message.matchAll(/\bkilo(?:gramo)?\b[^\d.!?;]{0,80}\ba\s+(\d{1,8}(?:[.,]\d{1,6})?)\s*bs\b(?!\s*\/)/g)];
  const priceMatches = [...prices.map(([,price,unit]) => ({price,unit})),
    ...kiloPrices.map(([,price]) => ({price,unit:"kg"}))];
  const [match] = priceMatches;
  const priceUnit = priceMatches.length === 1 && suppliesFound.length < 2
    ? match.unit === "l" ? "Bs/L" : `Bs/${match.unit}` : undefined;
  const dates = [...message.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(([date]) => date).filter(date => z.iso.date().safeParse(date).success);
  return { supplierId,supplyId,price:priceUnit ? match.price.replace(",",".") : undefined,priceUnit,
    effectiveDate:dates.length === 1 ? dates[0] : undefined };
}

export function createQuoteCapture(db:Store, extract?:typeof openai) {
  return async (raw:unknown) => {
    const input = captureRequest.parse(raw);
    const fallback = () => ({kind:"fallback" as const,candidates:[],fields:fallbackFields(input.text)});
    const start = performance.now();
    let metrics:ProviderResult|undefined;
    let outcome = "fallback";
    try {
      const schema = z.object({name:z.literal("extract_quotes"),input:quoteTool});
      const context = {text:input.text,suppliers,supplies:supplies.map(({id,name})=>({id,name}))};
      const tools = [{name:"extract_quotes",description:"Extract draft quotes from the source note",input_schema:z.toJSONSchema(quoteTool)}];
      let result: z.infer<typeof schema> | undefined;
      for (const provider of extract ? ["override"] : configuredProviders()) {
        try {
          if (provider === "ollama") metrics = await ollama(quotePrompt,context,z.toJSONSchema(schema),input.image);
          else if (provider === "openai" || provider === "override") metrics = await (extract ?? openai)(quotePrompt,context,tools,input.image);
          else continue;
          const parsed = schema.safeParse(metrics.call);
          if (parsed.success) { result = parsed.data; break; }
          await db.prepare("INSERT INTO ai_runs(provider,model,inputTokens,outputTokens,latency,outcome) VALUES(?,?,?,?,?,'schema_failure')")
            .run(metrics.provider,metrics.model,metrics.inputTokens,metrics.outputTokens,Math.round(performance.now()-start));
          metrics = undefined;
        } catch {
          await db.prepare("INSERT INTO ai_runs(provider,model,inputTokens,outputTokens,latency,outcome) VALUES(?,'',0,0,?,'provider_error')")
            .run(provider === "override" ? "test" : provider,Math.round(performance.now()-start));
        }
      }
      if (!result) return fallback();
      const inventory = await stock(db);
      const candidates = result.input.candidates.map(candidate => {
        const supplierId = resolve(candidate.supplierRef,suppliers);
        const supplyId = resolve(candidate.supplyRef,supplies);
        const supply = inventory.find(s=>s.id===supplyId);
        const unit = candidate.priceUnit && candidate.priceUnit in units ? units[candidate.priceUnit as keyof typeof units] : null;
        const conversion = isLocalQuoteUnit(candidate.priceUnit) ? { grams:localQuoteGrams[candidate.priceUnit],unit:candidate.priceUnit } : null;
        const localUnit = conversion !== null;
        let normalizedCost:number|null = null;
        try {
          if (conversion && supply?.unit === "g" && candidate.price) normalizedCost = normalizeLocalQuote(candidate.price,conversion.unit);
          else if (unit && unit.base === supply?.unit && candidate.price) normalizedCost = normalizeQuote(candidate.price,unit.divisor);
        } catch { /* Manager can enter a representable price manually. */ }
        const sourceVerified = input.text ? input.text.includes(candidate.sourceSpan) : false;
        const supplierMatches = Boolean(supplierId && supplierId===supply?.supplierId);
        const changePct = supply?.unitCost && normalizedCost !== null ? (normalizedCost/supply.unitCost-1)*100 : null;
        const affected = normalizedCost === null || !supply?.unitCost ? [] : products.flatMap(product => {
          const ingredient = product.recipe.find(line=>line.supplyId===supplyId);
          if (!ingredient) return [];
          const beforeCost = product.recipe.reduce((sum,line)=>sum+line.qty*(inventory.find(s=>s.id===line.supplyId)?.unitCost ?? 0),0);
          const afterCost = beforeCost + (normalizedCost!-supply.unitCost!)*ingredient.qty;
          return [{name:product.name,price:product.price,beforeCost,afterCost}];
        });
        const requiresPriceConfirmation = !sourceVerified || changePct !== null && Math.abs(changePct)>40;
        return {...candidate,supplierId,supplyId,normalizedCost,changePct,affected,localUnit,conversion,sourceVerified,supplierMatches,
          requiresConfirmation:localUnit || requiresPriceConfirmation,requiresPriceConfirmation };
      });
      outcome = candidates.some(candidate => candidate.supplierMatches && candidate.normalizedCost!==null) ? "quote_extracted" : "clarification";
      return { kind:outcome === "quote_extracted" ? "review" : "clarification",candidates,provider:metrics?.provider };
    } catch {
      return fallback();
    } finally {
      await db.prepare("INSERT INTO ai_runs(provider,model,inputTokens,outputTokens,latency,outcome) VALUES(?,?,?,?,?,?)")
        .run(metrics?.provider ?? "none",metrics?.model ?? "",metrics?.inputTokens ?? 0,metrics?.outputTokens ?? 0,Math.round(performance.now()-start),outcome);
    }
  };
}
