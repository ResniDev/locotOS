import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assistantRequest, line, mode, purchaseRequest, type Batch } from "../../shared/contract.js";
import { formatBs } from "../../shared/money.js";
import { products, supplies } from "../../shared/seed.js";
import type { PurchaseResult } from "../../shared/contract.js";
import type { Db } from "../db.js";
import { batchFromOrders, calculatePurchase, requirements } from "../purchase.js";
import { purchasePrompt } from "./prompts/purchase.js";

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
const tools = {
  submit_purchase_intent: intent,
  ask_clarification: z.object({ locale, question:z.string().min(1).max(300), missingFields:z.array(z.enum(["batch","budget","minimum"])).min(1).max(3) }),
  out_of_scope: z.object({ locale, reason:z.string().max(200) }),
};
const call = z.discriminatedUnion("name",[
  z.object({name:z.literal("submit_purchase_intent"),input:tools.submit_purchase_intent}),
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
  content:z.array(z.object({type:z.string(),name:z.string().optional(),input:z.unknown().optional()})),
  usage:z.object({input_tokens:z.int().nonnegative(),output_tokens:z.int().nonnegative()}),
});

type ToolDefinition = { name:string; description:string; input_schema:unknown };
type Image = { mediaType:string; data:string };

export async function claude(prompt: string, context: unknown, definitions:ToolDefinition[] = toolList, image?:Image): Promise<ProviderResult> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("Claude is not configured");
  const model = process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5";
  const response = await fetch("https://api.anthropic.com/v1/messages",{
    method:"POST", headers:{"content-type":"application/json","anthropic-version":"2023-06-01","x-api-key":key},
    signal:AbortSignal.timeout(8000),
    body:JSON.stringify({ model,system:prompt,max_tokens:768,tools:definitions,tool_choice:{type:"any",disable_parallel_tool_use:true},
      messages:[{role:"user",content:image ? [{ type:"image",source:{type:"base64",media_type:image.mediaType,data:image.data} },{type:"text",text:JSON.stringify(context)}] : JSON.stringify(context)}] }),
  });
  if (!response.ok) throw new Error("Claude request failed");
  const {content,usage} = responseShape.parse(await response.json());
  const blocks = content.filter(block => block.type === "tool_use");
  return { call:blocks.length === 1 ? blocks[0] : null, provider:"claude",model,inputTokens:usage.input_tokens,outputTokens:usage.output_tokens };
}

export async function ollama(prompt: string, context: unknown, schema: object = z.toJSONSchema(call), image?:Image): Promise<ProviderResult> {
  const model = (image && process.env.OLLAMA_VISION_MODEL) || process.env.OLLAMA_MODEL || "qwen2.5:7b-instruct";
  const response = await fetch("http://127.0.0.1:11434/api/chat",{
    method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(20000),
    body:JSON.stringify({model,stream:false,format:schema,options:{temperature:0},
      messages:[{role:"system",content:prompt},{role:"user",content:JSON.stringify(context),images:image ? [image.data] : undefined}]}),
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
type Conversation = { owner:string; fields:Fields; messages:string[]; language:"es"|"en"; working:boolean };
const questions = {
  es: { budget:"¿Cuál es tu presupuesto en Bs?", minimum:"¿El inventario puede quedar por debajo del mínimo?", fallback:"El asistente no está disponible. Continúa con el formulario.", scope:"Puedes revisar y aprobar la compra en el formulario." },
  en: { budget:"What is your budget in Bs?", minimum:"Can stock finish below its minimum?", fallback:"The assistant is unavailable. Continue with the form.", scope:"You can review and approve a purchase in the form." },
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
  const buy = result.requirements.filter(line => line.toBuy).map(line => {
    const supply = supplies.find(s => s.id === line.supplyId)!;
    return `${line.toBuy} ${supply.unit} ${es ? "de" : "of"} ${supply.name}`;
  });
  const what = orderNumbers ? (es ? `repetir los pedidos ${list(orderNumbers,"y")}` : `repeat orders ${list(orderNumbers,"and")}`) : (es ? "este lote" : "this batch");
  if (result.total === null) return es ? `Falta una cotización para ${what}. Registra el precio antes de calcular.` : `A quote is missing for ${what}. Record the price before calculating.`;
  if (!buy.length) return es ? `El inventario ya cubre ${what}.` : `Current stock already covers ${what}.`;
  const cost = es ? `Para ${what} faltan ${list(buy,"y")}: ${formatBs(result.total)} Bs.` : `To ${what} you need ${list(buy,"and")}: ${formatBs(result.total)} Bs.`;
  if (result.budget === null) return cost;
  if (result.shortfall !== null) return cost + (es ? ` Con ${formatBs(result.budget)} Bs faltan ${formatBs(result.shortfall)} Bs. ¿Puedes aumentar el presupuesto o reducir el lote?` :
    ` With ${formatBs(result.budget)} Bs the budget is short by ${formatBs(result.shortfall)} Bs. Can you raise it or reduce the batch?`);
  return cost + (es ? ` Con ${formatBs(result.budget)} Bs quedan ${formatBs(result.remaining!)} Bs.` : ` With ${formatBs(result.budget)} Bs, ${formatBs(result.remaining!)} Bs remain.`);
}

export function configuredProviders() {
  return (process.env.AI_PROVIDERS ?? (process.env.ANTHROPIC_API_KEY ? "claude" : "none")).split(",").map(name=>name.trim());
}

export function createAssistant(db: Db, override?: Provider) {
  const conversations = new Map<string,Conversation>();
  const configured = configuredProviders();
  const providers = override ? [override] : configured.flatMap<Provider>(name => name === "claude" ? [claude] : name === "ollama" ? [ollama] : []);
  const log = (metrics: ProviderResult | undefined, start:number, outcome:string) => db.prepare("INSERT INTO ai_runs(provider,model,inputTokens,outputTokens,latency,outcome) VALUES(?,?,?,?,?,?)")
    .run(metrics?.provider ?? "none",metrics?.model ?? "",metrics?.inputTokens ?? 0,metrics?.outputTokens ?? 0,Math.round(performance.now()-start),outcome);
  return async (raw:unknown, owner:string) => {
    const { conversationId, text } = assistantRequest.parse(raw);
    const existing = conversationId ? conversations.get(conversationId) : undefined;
    const matched = existing?.owner === owner ? existing : undefined;
    const id = matched ? conversationId! : randomUUID();
    const current:Conversation = matched ?? { owner, fields:{batch:null,budgetBs:null,endAboveMinimum:null,orderNumbers:null},messages:[],language:"es",working:false };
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
      const orders = db.prepare<[], { number:number; mode:string; at:string }>("SELECT number,mode,at FROM sales ORDER BY number DESC LIMIT 30").all().map(order => ({
        ...order, lines:db.prepare("SELECT productId,qty FROM sale_lines WHERE saleNumber=? ORDER BY id").all(order.number),
      }));
      const context = { messages:current.messages, confirmed:current.fields, products:products.map(({id,name})=>({id,name})), orders,
        historicalOrderNumbers:[98,99,100], today:new Date().toLocaleDateString("sv-SE",{timeZone:"America/La_Paz"}) };
      let output:ToolCall | undefined;
      let metrics:ProviderResult | undefined;
      let start = performance.now();
      for (const provider of providers) {
        for (let attempt=0; attempt<2; attempt++) {
          start = performance.now();
          try { metrics = await provider(purchasePrompt,context); }
          catch { log({call:null,provider:provider.name,model:provider === claude ? process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5" : process.env.OLLAMA_MODEL ?? "qwen2.5:7b-instruct",inputTokens:0,outputTokens:0},start,"provider_error"); break; }
          const parsed = call.safeParse(metrics.call);
          if (parsed.success) { output = parsed.data; break; }
          log(metrics,start,"schema_failure");
        }
        if (output) break;
      }
      if (!output) {
        log(undefined,start,"fallback");
        return reply("fallback",questions[current.language].fallback,{method:"form"});
      }
      current.language = output.input.locale;
      const words = questions[current.language];
      const askBatch = batchQuestion(current.language,orders.map(order => order.number).sort((a,b) => a-b));
      const provider = metrics!.provider;
      if (output.name === "out_of_scope") {
        log(metrics,start,"out_of_scope");
        return reply("out_of_scope",words.scope,{provider});
      }
      if (output.name === "ask_clarification") {
        const safe = grounded(output.input.question,current.messages);
        log(metrics,start,safe ? "clarification" : "grounding_fail");
        const field = output.input.missingFields[0];
        return reply("clarification",safe ? output.input.question : field === "batch" ? askBatch : words[field],{provider,missingFields:output.input.missingFields});
      }
      const input = output.input;
      if (!input.keepRecipes || !input.keepPrices) {
        log(metrics,start,"out_of_scope");
        return reply("out_of_scope",words.scope,{provider});
      }
      try {
        if (input.batch) {
          const proposed = "items" in input.batch ? input.batch.items : batchFromOrders(db,input.batch.fromOrders);
          requirements(proposed);
          current.fields = {...current.fields,batch:proposed,orderNumbers:"fromOrders" in input.batch ? input.batch.fromOrders : null};
        }
      } catch(error) {
        if (!(error instanceof z.ZodError)) throw error;
        log(metrics,start,"clarification");
        return reply("clarification",askBatch,{provider,missingFields:["batch"]});
      }
      const fields = current.fields = {
        ...current.fields,budgetBs:input.budgetBs ?? current.fields.budgetBs,endAboveMinimum:input.endAboveMinimum ?? current.fields.endAboveMinimum,
      };
      if (!fields.batch || fields.budgetBs === null) {
        log(metrics,start,"clarification");
        return reply("clarification",!fields.batch ? askBatch : words.budget,{provider,missingFields:[!fields.batch ? "batch" : "budget"]});
      }
      if (fields.endAboveMinimum === null) {
        const costs = [false,true].map(endAboveMinimum => calculatePurchase(db,{batch:fields.batch!,budgetBs:fields.budgetBs,endAboveMinimum}).total);
        const display = (cost:number|null) => cost === null ? "—" : formatBs(cost) + " Bs";
        const text = current.language === "es" ? `Puede quedar bajo el mínimo: ${display(costs[0])}. Mantener el mínimo: ${display(costs[1])}.` :
          `May finish below minimum: ${display(costs[0])}. Must keep minimum: ${display(costs[1])}.`;
        log(metrics,start,"clarification");
        return reply("clarification",text + " " + words.minimum,{provider,missingFields:["minimum"]});
      }
      const result = calculatePurchase(db,{batch:fields.batch,budgetBs:fields.budgetBs,endAboveMinimum:fields.endAboveMinimum});
      log(metrics,start,"intent");
      return reply("result",explainResult(current.language,result,fields.orderNumbers),{method:"assistant",result,provider});
    } finally { current.working = false; }
  };
}
