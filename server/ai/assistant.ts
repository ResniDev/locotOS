import { randomUUID } from "node:crypto";
import { detectAll } from "tinyld";
import { z } from "zod";
import { assistantRequest, line, mode, pricingTarget, purchaseRequest, type Batch, type PricingResult } from "../../shared/contract.js";
import { formatters } from "../../shared/display.js";
import { products, supplies } from "../../shared/seed.js";
import type { PurchaseResult } from "../../shared/contract.js";
import type { Store } from "../store.js";
import { batchFromOrders, calculatePurchase, requirements } from "../purchase.js";
import { pricingScenarios } from "../pricing.js";
import { ollamaPurchasePrompt, purchasePrompt } from "./prompts/purchase.js";

const locale = z.enum(["es","en"]);
const intent = z.object({
  locale,
  batch: z.union([
    z.object({fromOrders:z.array(z.int().positive()).min(1).max(30)}),
    z.object({items:z.array(line.extend({ mode })).min(1).max(100)}),
  ]).nullable(),
  budgetBs: purchaseRequest.shape.budgetBs,
  endAboveMinimum: z.boolean().nullable(),
  keepRecipes: z.boolean(),
  keepPrices: z.boolean(),
});
const pricingIntent = z.object({
  locale, productIds:z.array(z.string()).max(5), target:pricingTarget.nullable(), maxIncreaseBs:purchaseRequest.shape.budgetBs,
});
const tools = {
  submit_purchase_intent: intent,
  submit_pricing_intent: pricingIntent,
  ask_clarification: z.object({ locale, question:z.string().min(1).max(300), missingFields:z.array(z.enum(["batch","budget","minimum"])).min(1).max(3) }),
  out_of_scope: z.object({ locale, reason:z.string().max(200) }),
};
const call = z.discriminatedUnion("name",[
  z.object({name:z.literal("submit_purchase_intent"),input:tools.submit_purchase_intent}),
  z.object({name:z.literal("submit_pricing_intent"),input:tools.submit_pricing_intent}),
  z.object({name:z.literal("ask_clarification"),input:tools.ask_clarification}),
  z.object({name:z.literal("out_of_scope"),input:tools.out_of_scope}),
]);
type ToolCall = z.infer<typeof call>;
export type ProviderResult = { call: unknown; provider:string; model:string; inputTokens:number; outputTokens:number };
type Provider = (prompt:string, context:unknown) => Promise<ProviderResult>;

const toolList = Object.entries(tools).map(([name,schema]) => ({
  name, description: name.replaceAll("_"," "), input_schema: z.toJSONSchema(schema),
}));
const responseShape = z.object({
  choices:z.array(z.object({message:z.object({tool_calls:z.array(z.object({function:z.object({name:z.string(),arguments:z.string()})})).optional()})})).min(1),
  usage:z.object({prompt_tokens:z.int().nonnegative(),completion_tokens:z.int().nonnegative()}),
});

type ToolDefinition = { name:string; description:string; input_schema:unknown };
type Image = { mediaType:string; data:string };

export const openaiModel = () => process.env.OPENAI_MODEL ?? "gpt-4.1-mini";

export async function openai(prompt: string, context: unknown, definitions:ToolDefinition[] = toolList, image?:Image): Promise<ProviderResult> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OpenAI is not configured");
  const model = openaiModel();
  const text = JSON.stringify(context);
  const response = await fetch("https://api.openai.com/v1/chat/completions",{
    method:"POST", headers:{"content-type":"application/json",authorization:`Bearer ${key}`},
    signal:AbortSignal.timeout(8000),
    body:JSON.stringify({ model,max_completion_tokens:768,parallel_tool_calls:false,tool_choice:"required",
      tools:definitions.map(({name,description,input_schema}) => ({type:"function",function:{name,description,parameters:input_schema}})),
      messages:[{role:"system",content:prompt},{role:"user",content:image ? [{type:"image_url",image_url:{url:`data:${image.mediaType};base64,${image.data}`}},{type:"text",text}] : text}] }),
  });
  if (!response.ok) throw new Error("OpenAI request failed");
  const {choices,usage} = responseShape.parse(await response.json());
  const calls = choices[0].message.tool_calls ?? [];
  let call:unknown = null;
  // Malformed arguments count as a schema failure the caller retries, not as the provider being down.
  if (calls.length === 1) try { call = {name:calls[0].function.name,input:JSON.parse(calls[0].function.arguments)}; } catch { call = null; }
  return { call,provider:"openai",model,inputTokens:usage.prompt_tokens,outputTokens:usage.completion_tokens };
}

export async function ollama(prompt: string, context: unknown, schema: object = z.toJSONSchema(call), image?:Image, options?:{think:false}): Promise<ProviderResult> {
  const model = (image && process.env.OLLAMA_VISION_MODEL) || process.env.OLLAMA_MODEL || "qwen2.5:7b-instruct";
  const response = await fetch("http://127.0.0.1:11434/api/chat",{
    method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(20000),
    body:JSON.stringify({model,stream:false,format:schema,think:options?.think,options:{temperature:0},
      messages:[{role:"system",content:prompt},{role:"user",content:typeof context === "string" ? context : JSON.stringify(context),images:image ? [image.data] : undefined}]}),
  });
  if (!response.ok) throw new Error("Ollama request failed");
  const data = z.object({message:z.object({content:z.string()}),prompt_eval_count:z.number().optional(),eval_count:z.number().optional()}).parse(await response.json());
  return { call:JSON.parse(data.message.content),provider:"ollama",model,inputTokens:data.prompt_eval_count ?? 0,outputTokens:data.eval_count ?? 0 };
}

export function grounded(question: string, messages: string[]) {
  const numbers = (text:string) => text.match(/\d+(?:[.,]\d+)*/g) ?? [];
  const allowed = new Set(messages.flatMap(numbers));
  return numbers(question).every(number => allowed.has(number));
}

type Fields = { batch: Batch | null; budgetBs:string | null; endAboveMinimum:boolean | null; orderNumbers:number[] | null };
type Conversation = { owner:string; fields:Fields; pricing:string[]; messages:string[]; language:"es"|"en"; working:boolean };
const questions = {
  es: { dishes:"¿Para qué platos quieres calcular el precio?", increase:"¿Cuánto puede subir el precio como máximo, en Bs?", budget:"¿Cuál es tu presupuesto en Bs?", minimum:"¿El inventario puede quedar por debajo del mínimo?", fallback:"El asistente no está disponible. Continúa con el formulario.", scope:"Puedes revisar y aprobar la compra en el formulario." },
  en: { dishes:"Which dishes should I price?", increase:"What is the most the price can rise, in Bs?", budget:"What is your budget in Bs?", minimum:"Can stock finish below its minimum?", fallback:"The assistant is unavailable. Continue with the form.", scope:"You can review and approve a purchase in the form." },
};

const list = (items:(string|number)[], and:string) => items.length < 2 ? items.join("") : `${items.slice(0,-1).join(", ")} ${and} ${items.at(-1)}`;

export function batchQuestion(language:"es"|"en", liveOrders:number[]) {
  const today = liveOrders.length ? list(liveOrders,language === "es" ? "y" : "and") : "—";
  return language === "es"
    ? `¿Qué pedidos o productos quieres repetir? Pedidos de hoy: ${today}. Los pedidos 98, 99 y 100 son anteriores al inventario inicial.`
    : `Which orders or products should I repeat? Today's orders: ${today}. Orders 98, 99, and 100 predate the opening inventory.`;
}

export function explainResult(language:"es"|"en", result:PurchaseResult, orderNumbers:number[] | null) {
  const es = language === "es";
  const { money, quantity } = formatters[language];
  const buy = result.requirements.filter(line => line.toBuy).map(line => {
    const supply = supplies.find(s => s.id === line.supplyId)!;
    return `${quantity(line.toBuy)} ${supply.unit} ${es ? "de" : "of"} ${supply.name}`;
  });
  const what = orderNumbers ? (es ? `repetir los pedidos ${list(orderNumbers,"y")}` : `repeat orders ${list(orderNumbers,"and")}`) : (es ? "este lote" : "this batch");
  if (result.total === null) return es ? `Falta una cotización para ${what}. Registra el precio antes de calcular.` : `A quote is missing for ${what}. Record the price before calculating.`;
  if (!buy.length) return es ? `El inventario ya cubre ${what}.` : `Current stock already covers ${what}.`;
  const cost = es ? `Para ${what} faltan ${list(buy,"y")}: ${money(result.total)}.` : `To ${what} you need ${list(buy,"and")}: ${money(result.total)}.`;
  if (result.budget === null) return cost;
  if (result.shortfall !== null) return cost + (es ? ` Con ${money(result.budget)} faltan ${money(result.shortfall)}. ¿Puedes aumentar el presupuesto o reducir el lote?` :
    ` With ${money(result.budget)} the budget is short by ${money(result.shortfall)}. Can you raise it or reduce the batch?`);
  return cost + (es ? ` Con ${money(result.budget)} quedan ${money(result.remaining!)}.` : ` With ${money(result.budget)}, ${money(result.remaining!)} remain.`);
}

const dishName = (id:string) => products.find(p => p.id === id)!.name;

export function pricingQuestion(language:"es"|"en", keepBs:PricingResult, keepPct:PricingResult) {
  const { money, percent } = formatters[language];
  const options = keepBs.rows.map((row,i) => language === "es"
    ? `${dishName(row.productId)}: ${money(row.previousContribution)} por plato (precio ${money(row.price)}) o ${percent(row.previousMarginTenthsPct / 1000)} (precio ${money(keepPct.rows[i].price)})`
    : `${dishName(row.productId)}: ${money(row.previousContribution)} per dish (price ${money(row.price)}) or ${percent(row.previousMarginTenthsPct / 1000)} (price ${money(keepPct.rows[i].price)})`);
  return (language === "es" ? "¿Quieres mantener los mismos Bs por plato o el mismo porcentaje? " : "Do you want to keep the same Bs per dish or the same percentage? ") + options.join("; ") + ".";
}

export function explainPricing(language:"es"|"en", result:PricingResult) {
  const es = language === "es";
  const { money } = formatters[language];
  const goal = result.target === "keepContributionBs" ? (es ? "Para mantener los mismos Bs por plato" : "To keep the same Bs per dish")
    : result.target === "keepMarginPct" ? (es ? "Para mantener el mismo porcentaje de margen" : "To keep the same margin percentage")
    : (es ? `Subiendo como máximo ${money(result.rows[0].price - result.rows[0].currentPrice)}` : `Raising by at most ${money(result.rows[0].price - result.rows[0].currentPrice)}`);
  const prices = result.rows.map(row => `${dishName(row.productId)} ${money(row.price)} (${money(row.roundedPrice)} ${es ? "redondeado" : "rounded"})`).join("; ");
  return es
    ? `${goal}: ${prices}. Con los platos vendidos hoy se recuperan ${money(result.recovery)} de los ${money(result.batchLoss)} perdidos en el lote. Los precios del menú no cambian.`
    : `${goal}: ${prices}. With the dishes sold today this recovers ${money(result.recovery)} of the ${money(result.batchLoss)} lost on the batch. Menu prices are unchanged.`;
}

export function configuredProviders() {
  return (process.env.AI_PROVIDERS ?? (process.env.OPENAI_API_KEY ? "openai" : "none")).split(",").map(name=>name.trim());
}

function detectManagerLanguage(text:string) {
  const words = text.replace(/\bbs\b/giu,"").match(/\p{L}+/gu);
  if (!words || words.length < 2) return undefined;
  const [best,next] = detectAll(words.join(" "),{only:["es","en"]});
  if (!best || best.accuracy < 0.1 || best.accuracy - (next?.accuracy ?? 0) < 0.075) return undefined;
  if (best.lang === "es" || best.lang === "en") return best.lang;
}

export function createAssistant(db: Store, override?: Provider) {
  const conversations = new Map<string,Conversation>();
  const configured = configuredProviders();
  const providers = override ? [override] : configured.flatMap<Provider>(name => name === "openai" ? [openai] : name === "ollama" ? [ollama] : []);
  const log = (metrics: ProviderResult | undefined, start:number, outcome:string) => db.prepare("INSERT INTO ai_runs(provider,model,inputTokens,outputTokens,latency,outcome) VALUES(?,?,?,?,?,?)")
    .run(metrics?.provider ?? "none",metrics?.model ?? "",metrics?.inputTokens ?? 0,metrics?.outputTokens ?? 0,Math.round(performance.now()-start),outcome);
  return async (raw:unknown, owner:string) => {
    const { conversationId, text } = assistantRequest.parse(raw);
    const existing = conversationId ? conversations.get(conversationId) : undefined;
    const matched = existing?.owner === owner ? existing : undefined;
    const id = matched ? conversationId! : randomUUID();
    const current:Conversation = matched ?? { owner, fields:{batch:null,budgetBs:null,endAboveMinimum:null,orderNumbers:null},pricing:[],messages:[],language:"es",working:false };
    const reply = (kind:string,message:string,extra:object = {}) => ({ kind,conversationId:id,message,language:current.language,fields:current.fields,...extra });
    if (current.working) return reply("clarification",current.language === "es" ? "Espera la respuesta en curso." : "Wait for the current reply.");
    current.working = true;
    if (!matched && conversations.size >= 200) {
      const first = [...conversations].find(([,value]) => !value.working);
      if (first) conversations.delete(first[0]);
    }
    conversations.set(id,current);
    current.messages = [...current.messages.slice(-9),text];
    try {
      const orders = await db.transaction(async () => {
        const recent = await db.prepare<[], { number:number; mode:string; at:string }>("SELECT number,mode,at FROM sales ORDER BY number DESC LIMIT 30").all();
        return Promise.all(recent.map(async order => ({
          ...order, lines:await db.prepare("SELECT productId,qty FROM sale_lines WHERE saleNumber=? ORDER BY id").all(order.number),
        })));
      })();
      const context = { messages:current.messages, previousLanguage:current.language, confirmed:current.fields, pricingProducts:current.pricing, products:products.map(({id,name})=>({id,name})), orders,
        historicalOrderNumbers:[98,99,100], today:new Date().toLocaleDateString("sv-SE",{timeZone:"America/La_Paz"}) };
      let output:ToolCall | undefined;
      let metrics:ProviderResult | undefined;
      let start = performance.now();
      for (const provider of providers) {
        for (let attempt=0; attempt<2; attempt++) {
          start = performance.now();
          try {
            if (provider === ollama) {
              const {orders,products,confirmed,previousLanguage,pricingProducts,historicalOrderNumbers,today,messages} = context;
              const modelContext = JSON.stringify({
                orders,products,confirmed,
                previousLanguage:matched ? previousLanguage : undefined,
                pricingProducts,historicalOrderNumbers,today,earlierMessages:messages.slice(0,-1),
              });
              metrics = await ollama(ollamaPurchasePrompt,`Context: ${modelContext}\nLatest manager message: ${text}`,undefined,undefined,{think:false});
            } else {
              metrics = await provider(purchasePrompt,context);
            }
          } catch { await log({call:null,provider:provider.name,model:provider === openai ? openaiModel() : process.env.OLLAMA_MODEL ?? "qwen2.5:7b-instruct",inputTokens:0,outputTokens:0},start,"provider_error"); break; }
          const parsed = call.safeParse(metrics.call);
          if (parsed.success) { output = parsed.data; break; }
          await log(metrics,start,"schema_failure");
        }
        if (output) break;
      }
      if (!output) {
        await log(undefined,start,"fallback");
        return reply("fallback",questions[current.language].fallback,{method:"form"});
      }
      current.language = metrics?.provider === "ollama"
        ? detectManagerLanguage(text) ?? (matched ? current.language : output.input.locale)
        : output.input.locale;
      const words = questions[current.language];
      const askBatch = batchQuestion(current.language,orders.map(order => order.number).sort((a,b) => a-b));
      const provider = metrics!.provider;
      if (output.name === "out_of_scope") {
        await log(metrics,start,"out_of_scope");
        return reply("out_of_scope",words.scope,{provider});
      }
      if (output.name === "ask_clarification") {
        const safe = grounded(output.input.question,current.messages);
        await log(metrics,start,safe ? "clarification" : "grounding_fail");
        const field = output.input.missingFields[0];
        return reply("clarification",safe && current.language === output.input.locale ? output.input.question : field === "batch" ? askBatch : words[field],{provider,missingFields:output.input.missingFields});
      }
      if (output.name === "submit_pricing_intent") {
        const { target,maxIncreaseBs } = output.input;
        const productIds = output.input.productIds.length ? output.input.productIds : current.pricing;
        if (!productIds.length || productIds.some(id => !products.some(p => p.id === id))) {
          await log(metrics,start,"clarification");
          return reply("clarification",words.dishes,{provider,missingFields:["dishes"]});
        }
        current.pricing = productIds;
        if (target === null) {
          const [keepBs,keepPct] = await db.transaction(async () => Promise.all(
            (["keepContributionBs","keepMarginPct"] as const).map(target => pricingScenarios(db,{productIds,target})),
          ))();
          await log(metrics,start,"clarification");
          return reply("clarification",pricingQuestion(current.language,keepBs,keepPct),{provider,missingFields:["target"]});
        }
        if (target === "maxIncreaseBs" && maxIncreaseBs === null) {
          await log(metrics,start,"clarification");
          return reply("clarification",words.increase,{provider,missingFields:["maxIncrease"]});
        }
        const pricing = await pricingScenarios(db,{productIds,target,maxIncreaseBs:maxIncreaseBs ?? undefined});
        await log(metrics,start,"intent");
        return reply("pricing",explainPricing(current.language,pricing),{provider,pricing});
      }
      const input = output.input;
      if (!input.keepRecipes || !input.keepPrices) {
        await log(metrics,start,"out_of_scope");
        return reply("out_of_scope",words.scope,{provider});
      }
      try {
        if (input.batch) {
          const proposed = "items" in input.batch ? input.batch.items : await batchFromOrders(db,input.batch.fromOrders);
          requirements(proposed);
          current.fields = {...current.fields,batch:proposed,orderNumbers:"fromOrders" in input.batch ? input.batch.fromOrders : null};
        }
      } catch(error) {
        if (!(error instanceof z.ZodError)) throw error;
        await log(metrics,start,"clarification");
        return reply("clarification",askBatch,{provider,missingFields:["batch"]});
      }
      const fields = current.fields = {
        ...current.fields,budgetBs:input.budgetBs ?? current.fields.budgetBs,endAboveMinimum:input.endAboveMinimum ?? current.fields.endAboveMinimum,
      };
      if (!fields.batch || fields.budgetBs === null) {
        await log(metrics,start,"clarification");
        return reply("clarification",!fields.batch ? askBatch : words.budget,{provider,missingFields:[!fields.batch ? "batch" : "budget"]});
      }
      if (fields.endAboveMinimum === null) {
        const costs = await db.transaction(async () => Promise.all([false,true].map(async endAboveMinimum =>
          (await calculatePurchase(db,{batch:fields.batch!,budgetBs:fields.budgetBs,endAboveMinimum})).total,
        )))();
        const display = (cost:number|null) => cost === null ? "—" : formatters[current.language].money(cost);
        const text = current.language === "es" ? `Puede quedar bajo el mínimo: ${display(costs[0])}. Mantener el mínimo: ${display(costs[1])}.` :
          `May finish below minimum: ${display(costs[0])}. Must keep minimum: ${display(costs[1])}.`;
        await log(metrics,start,"clarification");
        return reply("clarification",text + " " + words.minimum,{provider,missingFields:["minimum"]});
      }
      const result = await calculatePurchase(db,{batch:fields.batch,budgetBs:fields.budgetBs,endAboveMinimum:fields.endAboveMinimum});
      await log(metrics,start,"intent");
      return reply("result",explainResult(current.language,result,fields.orderNumbers),{method:"assistant",result,provider});
    } finally { current.working = false; }
  };
}
