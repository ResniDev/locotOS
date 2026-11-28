import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { formatBs, normalizeQuote } from "../shared/money.js";
import type { Batch, PricingResult, PurchaseResult, Role, TicketStatus } from "../shared/contract.js";
import { products, supplies } from "../shared/seed.js";
import "./style.css";

const roles: Record<Role, string> = { cashier: "Caja", kitchen: "Cocina", bar: "Bar", manager: "Gerencia" };
const activeRole = (Object.keys(roles) as Role[]).find(role => location.pathname.split("/")[1] === role);
const bs = (n: number | null) => n === null ? "Sin cotización" : `${formatBs(n)} Bs`;
const exactBs = (n:number) => n % 10_000 === 0 ? bs(n) : `${(n/1_000_000).toFixed(6).replace(/0+$/,"")} Bs`;

class RequestError extends Error {
  constructor(message:string, public status:number, public code?:string, public details?:unknown) { super(message); }
}
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join("");

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch("/api" + path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(result.error?.message ?? "Error de conexión",response.status,result.error?.code,result.error?.details);
  return result;
}

function useResource<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    try { setData(await api<T>(path)); setError(""); }
    catch (error) { setError(String(error)); }
  },[path]);
  useEffect(() => {
    void refresh();
    const events = new EventSource("/api/events");
    let seenVersion: string | undefined;
    let silence: ReturnType<typeof setTimeout>;
    // The server sends a heartbeat every 5 s; 12 s of silence means this device lost the LAN.
    const alive = () => { setStale(false); clearTimeout(silence); silence = setTimeout(() => setStale(true),12_000); };
    const versionSeen = (version: string) => {
      if (version !== seenVersion) void refresh();
      seenVersion = version;
    };
    events.onmessage = message => { alive(); seenVersion = String(JSON.parse(message.data).stateVersion); void refresh(); };
    events.addEventListener("connected", message => { alive(); seenVersion = message.data; void refresh(); });
    events.addEventListener("heartbeat", message => { alive(); versionSeen(message.data); });
    events.onerror = () => setStale(true);
    return () => { clearTimeout(silence); events.close(); };
  },[refresh]);
  return { data,error,stale,refresh };
}

type Payload = { mode: "table"|"takeaway"; table?: number; lines: { productId: string; qty: number }[]; idempotencyKey: string };
type Shortage = { supplyId:string; needed:number; available:number };
type Order = { number:number; mode:string; table:number|null; total:number; status:"open"|"ready"|"delivered"; tickets:{ station:string; status:TicketStatus }[] };
const supplyById = (id:string) => supplies.find(s => s.id === id)!;
const orderStatus = { open:"En preparación", ready:"Listo para entregar", delivered:"Entregado" };

function Cashier() {
  const { data,error,stale } = useResource<{ products: typeof products }>("/menu");
  const orders = useResource<Order[]>("/sales");
  const [mode,setMode] = useState<"table"|"takeaway">("table");
  const [table,setTable] = useState(1);
  const [qty,setQty] = useState<Record<string,number>>({});
  const [result,setResult] = useState("");
  const [shortages,setShortages] = useState<Shortage[]>([]);
  const [busy,setBusy] = useState(false);
  const [pending,setPending] = useState<Payload | null>(() => JSON.parse(localStorage.getItem("pending-sale") ?? "null"));
  const lines = (data?.products ?? []).filter(p => qty[p.id] > 0).map(p => ({ productId: p.id, qty: qty[p.id] }));
  const total = (data?.products ?? []).reduce((sum,p) => sum + (qty[p.id] ?? 0) * p.price,0);
  const containers = mode === "takeaway" ? (data?.products ?? []).filter(p => p.station === "kitchen").reduce((sum,p) => sum + (qty[p.id] ?? 0),0) : 0;
  const short = new Set(shortages.map(line => line.supplyId));
  const settle = () => { localStorage.removeItem("pending-sale"); setPending(null); };
  const accepted = (sale: { number:number; total:number }) => {
    settle(); setQty({}); setShortages([]);
    setResult(`Pedido ${sale.number} confirmado · ${bs(sale.total)}`);
    void orders.refresh();
  };
  const send = useCallback(async (payload: Payload) => {
    setBusy(true); setResult(""); setShortages([]);
    try { accepted(await api<{ number:number; total:number }>("/sales",payload)); }
    catch (err) {
      if (err instanceof RequestError && [409,422].includes(err.status)) {
        settle();
        if (err.code === "INSUFFICIENT_STOCK") setShortages(err.details as Shortage[]);
      }
      setResult(String(err));
    }
    finally { setBusy(false); }
  },[orders.refresh]);
  // The sale may have committed before the response was lost, so look the key up before resending it.
  const recover = useCallback(async (payload: Payload) => {
    setBusy(true);
    try {
      accepted(await api<{ number:number; total:number }>("/sales/by-key/" + encodeURIComponent(payload.idempotencyKey)));
      setBusy(false);
    } catch (err) {
      setBusy(false);
      if (err instanceof RequestError && err.status === 404) await send(payload);
      else setResult("Sin conexión. El pedido se recuperará al reconectar.");
    }
  },[send]);
  const [initial] = useState(pending);
  useEffect(() => { if (initial) void recover(initial); },[initial,recover]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return recover(pending);
    const payload: Payload = { mode, table: mode === "table" ? table : undefined, lines, idempotencyKey: newKey() };
    localStorage.setItem("pending-sale",JSON.stringify(payload));
    setPending(payload);
    await send(payload);
  }
  return <section><h1>Nuevo pedido</h1>{stale && <p role="status">Sin conexión con la caja. Los datos pueden estar desactualizados.</p>}{error && <p role="alert">{error}</p>}
    <form onSubmit={submit}>
      <fieldset disabled={busy || !!pending}><legend>Servicio</legend><div className="fields">
        <label>Modalidad<select value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="table">En mesa</option><option value="takeaway">Para llevar</option></select></label>
        {mode === "table" && <label>Mesa<input type="number" min="1" max="20" required value={table} onChange={e => setTable(e.target.valueAsNumber)}/></label>}
      </div><ul className="rows">{data?.products.map(p => <li key={p.id} className={qty[p.id] > 0 && p.recipe.some(line => short.has(line.supplyId)) ? "warning" : undefined}><label className="product"><span>{p.name}<small>{bs(p.price)}</small></span>
        <input type="number" min="0" max="500" value={qty[p.id] ?? ""} placeholder="0" onChange={e => setQty({ ...qty,[p.id]: Number(e.target.value) })}/></label></li>)}</ul></fieldset>
      {containers > 0 && <p>{containers} envases incluidos</p>}
      {pending ? <p role="status">Confirmando… {pending.lines.reduce((sum,line) => sum + line.qty,0)} porciones.</p> : <p><strong>Total {bs(total)}</strong></p>}
      {shortages.length > 0 && <ul role="alert">{shortages.map(line => {
        const supply = supplyById(line.supplyId);
        return <li key={line.supplyId}>Falta {supply.name.toLowerCase()}: se necesitan {line.needed} {supply.unit}, hay {line.available} {supply.unit}</li>;
      })}</ul>}
      <button disabled={busy || (!lines.length && !pending)}>{pending ? "Recuperar pedido" : "Confirmar pedido"}</button>
    </form>{result && <p role="status">{result}</p>}
    <h2>Pedidos aceptados</h2>
    {orders.data?.every(order => order.status === "delivered") && <p>Los pedidos confirmados aparecerán aquí.</p>}
    <ul className="rows">{orders.data?.filter(order => order.status !== "delivered").map(order => <li key={order.number}>
      <span>Pedido {order.number} · {order.table ? `Mesa ${order.table}` : "Para llevar"} · {orderStatus[order.status]}
        <small>{order.tickets.map(t => `${roles[t.station as Role]}: ${ticketLabels[t.status]}`).join(" · ")}</small></span>
      {order.status === "ready" && <button disabled={busy} onClick={() => void api(`/sales/${order.number}/deliver`,{}).then(orders.refresh,err => setResult(String(err)))}>Entregado</button>}
    </li>)}</ul></section>;
}

type Ticket = { id:number; saleNumber:number; status:TicketStatus; lines:{ qty:number; name:string }[] };
const ticketLabels = { pending:"Pendiente", in_preparation:"En preparación", ready:"Listo" };
const nextStatus = { pending:"in_preparation", in_preparation:"ready" } as const;
function Station({ station }: { station:"kitchen"|"bar" }) {
  const { data,error,stale,refresh } = useResource<Ticket[]>("/tickets?station=" + station);
  const [failure,setFailure] = useState("");
  const [busy,setBusy] = useState<number>();
  const [undo,setUndo] = useState<{ id:number; from:TicketStatus; to:TicketStatus }>();
  useEffect(() => {
    if (!undo) return;
    const expire = setTimeout(() => setUndo(undefined),10_000);
    return () => clearTimeout(expire);
  },[undo]);
  async function move(id:number, expectedStatus:TicketStatus, to:TicketStatus, undoable:boolean) {
    setBusy(id); setFailure("");
    try { await api(`/tickets/${id}/transition`,{ to,expectedStatus }); setUndo(undoable ? { id,from:expectedStatus,to } : undefined); }
    catch (err) { setFailure(String(err)); }
    finally { setBusy(undefined); await refresh(); }
  }
  const card = (ticket: Ticket) => {
    const { status } = ticket;
    return <article key={ticket.id}><header><h2>Pedido {ticket.saleNumber}</h2><span>{ticketLabels[status]}</span></header>
    <ul>{ticket.lines.map((line,i) => <li key={i}>{line.qty} × {line.name}</li>)}</ul>
    {status !== "ready" && <button disabled={stale || busy !== undefined} onClick={() => void move(ticket.id,status,nextStatus[status],true)}>
      {status === "pending" ? "Iniciar preparación" : "Marcar listo"}</button>}
    {undo?.id === ticket.id && <button className="secondary" disabled={stale || busy !== undefined} onClick={() => void move(ticket.id,undo.to,undo.from,false)}>Deshacer</button>}
  </article>;
  };
  const ready = data?.filter(ticket => ticket.status === "ready") ?? [];
  return <section><h1>Pedidos de {roles[station].toLowerCase()}</h1>
    {stale && <p role="status">Sin conexión con la caja. Los datos pueden estar desactualizados.</p>}
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {data?.length === 0 && <p>Los pedidos confirmados aparecerán aquí.</p>}
    <div className="tickets">{data?.filter(ticket => ticket.status !== "ready").map(card)}</div>
    {ready.length > 0 && <><h2>Listos</h2><div className="tickets">{ready.map(card)}</div></>}
  </section>;
}

type Supply = { id:string; name:string; unit:string; supplierId:string; unitCost:number|null; onHand:number; minimum:number };
type Summary = {
  live:{ orderCount:number; revenue:number; contribution:number };
  inventory:Supply[]; suppliers:{ id:string; name:string }[];
  margins:{ id:string; name:string; price:number; previousCost:number; currentCost:number }[];
  historicalOrders:{ id:string; mode:string }[];
  sales:{ number:number; total:number; cost:number }[];
  productsSold:{ productId:string; qty:number }[];
  batchCost:number; previousBatchCost:number; packagingCost:number; batchCoverage:number|null;
};
type Candidate = {
  supplierId:string|null; supplyId:string|null; supplierMatches:boolean; price:string|null; priceUnit:string|null;
  normalizedCost:number|null; changePct:number|null; sourceSpan:string; effectiveDate:string|null;
  localUnit:boolean; requiresConfirmation:boolean; affected:{name:string;price:number;beforeCost:number;afterCost:number}[];
};
type Quote = { id:string; supplyId:string; supplierId:string; price:string; unit:string; effectiveAt:string; source:string; unitCost:number };

function Quotes({ summary, refresh, onModelCall }: { summary: Summary; refresh: () => Promise<void>; onModelCall:() => void }) {
  const [supplierId,setSupplier] = useState("PROV-01");
  const [supplyId,setSupply] = useState("INS-01");
  const [price,setPrice] = useState("");
  const [unit,setUnit] = useState("");
  const [effectiveAt,setDate] = useState(new Date().toLocaleDateString("sv-SE",{ timeZone:"America/La_Paz" }));
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState("");
  const [photo,setPhoto] = useState<File>();
  const [candidates,setCandidates] = useState<Candidate[]>([]);
  const [source,setSource] = useState<string>();
  const [confirm,setConfirm] = useState(false);
  const supply = summary.inventory.find(s => s.id === supplyId);
  const options = supply?.unit === "g" ? ["Bs/kg","Bs/g"] : supply?.unit === "ml" ? ["Bs/L","Bs/ml"] : ["Bs/unid"];
  const priceUnit = unit || options[0];
  const history = useResource<Quote[]>("/quotes?supplyId=" + supplyId);
  let normalized: number | null = null;
  try { normalized = normalizeQuote(price,priceUnit === "Bs/kg" || priceUnit === "Bs/L" ? 1000 : 1); } catch { /* Draft may be incomplete. */ }
  return <section id="quotes"><h2>Cotizaciones</h2>
    <details><summary>Capturar mensaje o foto del proveedor</summary>
      <form onSubmit={async e => {
        e.preventDefault(); setStatus(""); setBusy(true); setCandidates([]);
        try {
          const image = photo ? await new Promise<{mediaType:string;data:string}>((resolve,reject) => {
            const reader = new FileReader();
            reader.onerror = reject;
            reader.onload = () => resolve({mediaType:photo.type,data:String(reader.result).split(",")[1]});
            reader.readAsDataURL(photo);
          }) : undefined;
          const reply = await api<{kind:string;candidates:Candidate[]}>("/quote-capture",image ? {image} : {text:note});
          setCandidates(reply.candidates); onModelCall();
          if (reply.kind === "fallback") setStatus("Continúa con el formulario de cotización.");
          if (reply.kind === "clarification") setStatus("Revisa el proveedor, el insumo, el precio y la unidad.");
        } catch (error) { setStatus(String(error)); } finally { setBusy(false); }
      }}>
        <label>Mensaje del proveedor<textarea maxLength={10000} value={note} onChange={e=>setNote(e.target.value)}/></label>
        <label>Foto de la nota<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{
          const selected=e.target.files?.[0];
          if (selected && selected.size > 3_000_000) { e.target.value=""; setPhoto(undefined); setStatus("Elige una foto de hasta 3 MB."); }
          else setPhoto(selected);
        }}/></label>
        <button disabled={busy || !photo && !note.trim()}>Extraer borradores</button>
      </form>
      {candidates.map((candidate,i)=><article key={i}>
        <h3>{candidate.supplyId ?? "Insumo por confirmar"} · {candidate.price ?? "Precio por confirmar"} {candidate.priceUnit ?? ""}</h3>
        <blockquote>{candidate.sourceSpan}</blockquote>
        <p>{candidate.supplierMatches ? candidate.supplierId : "Proveedor por confirmar"}</p>
        {candidate.changePct !== null && <p>{candidate.normalizedCost! / 1000000} Bs/unidad base · {candidate.changePct.toFixed(1)}%</p>}
        {candidate.localUnit && <p>Confirma cuántos gramos representa la unidad del proveedor y escribe el precio equivalente por kg o g en el formulario.</p>}
        <ul>{candidate.affected.map(item=><li key={item.name}>{item.name} · {((item.price-item.beforeCost)*100/item.price).toFixed(1)}% → {((item.price-item.afterCost)*100/item.price).toFixed(1)}%</li>)}</ul>
        <button type="button" onClick={()=>{
          if (candidate.supplierMatches && candidate.supplierId && candidate.supplyId) { setSupplier(candidate.supplierId); setSupply(candidate.supplyId); }
          const quotedUnit = candidate.priceUnit;
          if (candidate.supplierMatches && candidate.normalizedCost !== null && quotedUnit) {
            if (quotedUnit === "Bs/docena") { setUnit("Bs/unid"); setPrice(String(candidate.normalizedCost/1000000)); }
            else { setUnit(quotedUnit); setPrice(candidate.price ?? ""); }
          } else { setUnit(""); setPrice(""); }
          if (candidate.effectiveDate) setDate(candidate.effectiveDate);
          setSource(photo ? candidate.sourceSpan : note); setConfirm(candidate.requiresConfirmation || !candidate.supplierMatches);
          document.querySelector<HTMLInputElement>("#quote-price")?.focus();
        }}>Revisar en el formulario</button>
      </article>)}
    </details>
    <form onSubmit={async e => {
      e.preventDefault(); setStatus(""); setBusy(true);
      try {
        if (confirm && !window.confirm("Confirma que verificaste el proveedor, el precio y la unidad.")) return;
        await api("/quotes",{ supplierId,supplyId,price,unit:priceUnit,effectiveAt,source:source ? "assistant" : "manual",rawText:source });
        setStatus("Cotización guardada."); setSource(undefined); setConfirm(false); await refresh(); await history.refresh();
      }
      catch(err) { setStatus(String(err)); } finally { setBusy(false); }
    }}><div className="fields">
      <label>Proveedor<select value={supplierId} onChange={e => {
        setSupplier(e.target.value); setSupply(summary.inventory.find(s => s.supplierId === e.target.value)!.id); setUnit("");
      }}>{summary.suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>Insumo<select value={supplyId} onChange={e => { setSupply(e.target.value); setUnit(""); }}>
        {summary.inventory.filter(s => s.supplierId === supplierId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>Precio<input id="quote-price" required type="number" min="0.000001" step="0.000001" value={price} onChange={e => setPrice(e.target.value)}/></label>
      <label>Unidad<select value={priceUnit} onChange={e => setUnit(e.target.value)}>{options.map(u => <option key={u}>{u}</option>)}</select></label>
      <label>Vigente desde<input required type="date" value={effectiveAt} onChange={e => setDate(e.target.value)}/></label>
    </div>
    {normalized !== null && <p>{normalized / 1000000} Bs/{supply?.unit}
      {supply?.unitCost ? ` · ${((normalized / supply.unitCost - 1) * 100).toFixed(1)}% · ${(normalized - supply.unitCost) / 1000000} Bs/${supply.unit}` : ""}</p>}
    {normalized !== null && supply?.unitCost != null && <ul>{products.flatMap(product => {
      const ingredient = product.recipe.find(line => line.supplyId === supply.id);
      const current = summary.margins.find(item=>item.id===product.id);
      if (!ingredient || !current) return [];
      const projected = current.currentCost + ingredient.qty * (normalized - supply.unitCost!);
      const margin = (cost:number) => ((current.price-cost)*100/current.price).toFixed(1) + "%";
      return <li key={product.id}>{product.name} · {margin(current.currentCost)} → {margin(projected)}</li>;
    })}</ul>}
    <button disabled={busy || normalized === null}>Guardar cotización</button></form>
    {status && <p role="status">{status}</p>}
    <details><summary>Historial de cotizaciones</summary><ul>{history.data?.map(q => <li key={q.id}>{q.effectiveAt} · {q.supplierId} · {q.price} {q.unit} · {q.unitCost} µBs/{supply?.unit} · {q.source}</li>)}</ul></details>
  </section>;
}

type Plan = PurchaseResult;
type Method = "form"|"assistant"|"assistant-local";
const methodLabels: Record<Method,string> = { form:"Formulario", assistant:"Modelo en la nube", "assistant-local":"Modelo local (sin internet)" };
function planChanges(before:Plan, after:Plan) {
  const lines = after.requirements.flatMap(line => {
    const old = before.requirements.find(r => r.supplyId === line.supplyId);
    if (old?.toBuy === line.toBuy && old.lineCost === line.lineCost) return [];
    const { name,unit } = supplyById(line.supplyId);
    return [`${name}: ${old?.toBuy ?? 0} → ${line.toBuy} ${unit} · ${bs(old?.lineCost ?? 0)} → ${bs(line.lineCost)}`];
  });
  return [`Total: ${bs(before.total)} → ${bs(after.total)}`,...lines];
}
type PlanInput = { orderNumbers?:number[]; batch?:Batch; budgetBs:string|null; endAboveMinimum:boolean };
type AssistantReply = {
  kind:string; conversationId:string; message:string; provider?:string;
  fields:{ orderNumbers:number[]|null; batch:Batch|null; budgetBs:string|null; endAboveMinimum:boolean|null };
  result?:Plan;
  pricing?:PricingResult;
};

function Purchase({ inventory, onModelCall }: { inventory:Supply[]; onModelCall:() => void }) {
  const [orders,setOrders] = useState("101,102,103");
  const [budget,setBudget] = useState("80");
  const [minimum,setMinimum] = useState(false);
  const [batch,setBatch] = useState<Batch>();
  const [review,setReview] = useState<{ result:Plan; input:PlanInput; method:Method }>();
  const [proposal,setProposal] = useState<{ id:string; status:"draft"|"approved"|"received"; inputVersion:number; receiptKey:string }>();
  const [received,setReceived] = useState<Record<string,number>>({});
  const [changes,setChanges] = useState<string[]>([]);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [reply,setReply] = useState<AssistantReply>();
  const form = (batch?:Batch):PlanInput => ({
    ...(batch ? {batch} : {orderNumbers:orders.split(",").map(Number)}), budgetBs:budget || null, endAboveMinimum:minimum,
  });
  const perform = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  };
  const supply = (id:string) => inventory.find(s => s.id === id);
  const result = review?.result;
  return <section id="purchases"><h2>Compra para repetir pedidos</h2>
    <form onSubmit={e => {
      e.preventDefault();
      void perform(async () => {
        const answer = await api<AssistantReply>("/assistant/messages",{ text:message,conversationId:reply?.conversationId });
        setReply(answer); setMessage(""); onModelCall();
        if (answer.kind === "fallback" || answer.result) {
          if (answer.fields.orderNumbers) { setOrders(answer.fields.orderNumbers.join(",")); setBatch(undefined); }
          else if (answer.fields.batch) setBatch(answer.fields.batch);
          if (answer.fields.budgetBs !== null) setBudget(answer.fields.budgetBs);
          if (answer.fields.endAboveMinimum !== null) setMinimum(answer.fields.endAboveMinimum);
        }
        if (answer.result && answer.fields.batch && answer.fields.endAboveMinimum !== null) {
          setReview({ result:answer.result,method:answer.provider === "ollama" ? "assistant-local" : "assistant",
            input:{ batch:answer.fields.batch,budgetBs:answer.fields.budgetBs,endAboveMinimum:answer.fields.endAboveMinimum } });
          setProposal(undefined); setChanges([]);
        }
        if (answer.kind === "fallback") document.querySelector<HTMLInputElement>("#purchase-budget")?.focus();
      });
    }}><label>Asistente de compras<textarea required maxLength={10000} value={message} onChange={e=>setMessage(e.target.value)} placeholder="Repite esos tres pedidos con un presupuesto de 80 Bs."/></label>
      <button disabled={busy}>Enviar al asistente</button></form>
    {reply?.message && <p role="status">{reply.message}</p>}
    {reply?.pricing && <PricingTable result={reply.pricing}/>}
    <form onSubmit={e => {
      e.preventDefault();
      void perform(async () => {
        const input = form(batch);
        setReview({ result:await api("/purchase-plans/calculate",input), input, method:"form" });
        setProposal(undefined); setChanges([]);
      });
    }}><div className="fields">
      {batch ? <div><p>{batch.map(l=>`${l.qty} × ${l.productId} (${l.mode === "table" ? "mesa" : "para llevar"})`).join(", ")}</p><button type="button" onClick={()=>setBatch(undefined)}>Elegir pedidos</button></div> :
        <label>Pedidos separados por coma<input required value={orders} onChange={e => setOrders(e.target.value)}/></label>}
      <label>Presupuesto (Bs)<input id="purchase-budget" type="number" min="0" step="0.01" value={budget} onChange={e => setBudget(e.target.value)}/></label>
      <label className="check"><input type="checkbox" checked={minimum} onChange={e => setMinimum(e.target.checked)}/> Mantener el mínimo después del próximo lote</label>
    </div><button disabled={busy}>Calcular compra</button></form>
    {error && <p role="alert">{error}</p>}
    {result && review && <div aria-live="polite"><h3>Compra para el lote · {bs(result.total)}</h3>
      <p>{methodLabels[review.method]} · Presupuesto {result.budget === null ? "sin límite" : bs(result.budget)} · {review.input.endAboveMinimum ? "Mantener el mínimo" : "Puede quedar bajo el mínimo"}</p>
      {result.shortfall !== null && <p>Faltan {bs(result.shortfall)} en el presupuesto.</p>}
      {result.remaining !== null && <p>Quedan {bs(result.remaining)} del presupuesto.</p>}
      <ul>{result.requirements.filter(r => r.toBuy).map(r => <li key={r.supplyId}>{supply(r.supplyId)?.name} · {r.toBuy} {supply(r.supplyId)?.unit} · {bs(r.lineCost)}</li>)}</ul>
      <p>Reponer hasta el mínimo cuesta <strong>{bs(result.replenishment.total)}</strong>. {result.replenishment.coversBatch ? "Cubre el lote." : "No cubre el lote."}</p>
      {result.replenishment.missing.length > 0 && <ul>{result.replenishment.missing.map(line => <li key={line.supplyId}>Faltan {line.short} {supply(line.supplyId)?.unit} de {supply(line.supplyId)?.name} después de reponer</li>)}</ul>}
      {result.feasible && !proposal && <button disabled={busy} onClick={() => void perform(async () => {
        const saved = await api<{ id:string }>("/purchase-proposals",{ input:review.input,inputVersion:result.inputVersion,method:review.method });
        setProposal({ id:saved.id,status:"draft",inputVersion:result.inputVersion,receiptKey:newKey() });
      })}>Guardar propuesta</button>}
      {changes.length > 0 && <div role="alert"><p>El inventario o una cotización cambió. Revisa los nuevos montos y aprueba de nuevo.</p><ul>{changes.map(change => <li key={change}>{change}</li>)}</ul></div>}
      {proposal?.status === "draft" && result.feasible && <button disabled={busy} onClick={() => void perform(async () => {
        try {
          await api(`/purchase-proposals/${proposal.id}/approve`,{ inputVersion:proposal.inputVersion });
          setChanges([]);
          setReceived(Object.fromEntries(result.requirements.filter(r => r.toBuy).map(r => [r.supplyId,r.toBuy])));
          setProposal({ ...proposal,status:"approved" });
        } catch (err) {
          if (!(err instanceof RequestError) || err.code !== "STALE_INPUTS") throw err;
          const latest = (err.details as { result:Plan }).result;
          setChanges(planChanges(result,latest));
          setReview({ ...review,result:latest });
          setProposal({ ...proposal,inputVersion:latest.inputVersion });
        }
      })}>Aprobar compra</button>}
      {proposal?.status === "approved" && <form onSubmit={e => {
        e.preventDefault();
        void perform(async () => {
          await api(`/purchase-proposals/${proposal.id}/receive`,{ idempotencyKey:proposal.receiptKey,
            lines:Object.entries(received).map(([supplyId,qtyReceived]) => ({ supplyId,qtyReceived })) });
          setProposal({ ...proposal,status:"received" });
        });
      }}><p>Compra aprobada. Registra lo que llegó; puede diferir de lo pedido.</p><div className="fields">
        {Object.entries(received).map(([supplyId,qty]) => <label key={supplyId}>{supply(supplyId)?.name} ({supply(supplyId)?.unit})
          <input type="number" min="0" step="1" required value={qty} onChange={e => setReceived({ ...received,[supplyId]:e.target.valueAsNumber })}/></label>)}
      </div><button disabled={busy}>Registrar recepción</button></form>}
      {proposal?.status === "received" && <p>Recepción registrada en el inventario.</p>}
    </div>}
  </section>;
}
const tenths = (value:number) => (value / 10).toFixed(1) + "%";
function PricingTable({ result }: { result:PricingResult }) {
  return <><div className="scroll"><table><thead><tr><th>Plato</th><th>Precio actual</th><th>Costo actual</th><th>Precio sugerido</th><th>Redondeado</th><th>Contribución</th><th>Margen</th></tr></thead>
    <tbody>{result.rows.map(row => <tr key={row.productId}><th>{products.find(p => p.id === row.productId)?.name}</th><td>{bs(row.currentPrice)}</td><td>{exactBs(row.cost)}</td>
      <td>{exactBs(row.price)}</td><td>{bs(row.roundedPrice)}</td><td>{exactBs(row.contribution)}</td><td>{tenths(row.marginTenthsPct)}</td></tr>)}</tbody></table></div>
    <p>Con los platos vendidos hoy se recuperan {bs(result.recovery)} de los {bs(result.batchLoss)} perdidos en el lote. Es una referencia: los precios del menú no cambian.</p></>;
}

function PricingPanel() {
  const [target,setTarget] = useState<PricingResult["target"]>("keepContributionBs");
  const [maxIncrease,setMaxIncrease] = useState("1");
  const [result,setResult] = useState<PricingResult>();
  const [error,setError] = useState("");
  return <details><summary>Precio para recuperar el margen</summary>
    <form onSubmit={async e => {
      e.preventDefault(); setError("");
      try {
        setResult(await api<PricingResult>("/pricing/scenarios",{ productIds:["PROD-01","PROD-02","PROD-03"],target,
          maxIncreaseBs:target === "maxIncreaseBs" ? maxIncrease : undefined }));
      } catch (err) { setError(String(err)); }
    }}><div className="fields">
      <label>Objetivo<select value={target} onChange={e => setTarget(e.target.value as PricingResult["target"])}>
        <option value="keepContributionBs">Mantener los Bs por plato</option><option value="keepMarginPct">Mantener el % de margen</option><option value="maxIncreaseBs">Subir como máximo</option></select></label>
      {target === "maxIncreaseBs" && <label>Aumento máximo (Bs)<input type="number" min="0" step="0.01" required value={maxIncrease} onChange={e => setMaxIncrease(e.target.value)}/></label>}
    </div><button>Calcular precios</button></form>
    {error && <p role="alert">{error}</p>}
    {result && <PricingTable result={result}/>}
  </details>;
}

type Connectivity = { providers:string[]; cloud:"reachable"|"unreachable"|"unknown"; local:"reachable"|"unreachable"|"unknown" };
function ConnectionLabel({ status }: { status?:Connectivity }) {
  if (!status) return null;
  const text = !status.providers.length ? "Asistente desactivado · formularios disponibles"
    : status.cloud === "unreachable" ? (status.local === "reachable" ? "Solo red local · modelo local activo" : "Solo red local")
    : status.cloud === "reachable" ? "En línea" : "Conexión a internet sin verificar";
  return <p className="connection" role="status">{text}</p>;
}

function Manager() {
  const { data,error,stale,refresh } = useResource<Summary>("/manager/summary");
  const connectivity = useResource<Connectivity>("/connectivity");
  if (!data) return <p role="status">{error || "Cargando gerencia…"}</p>;
  const percent = (price:number,cost:number) => (Math.round((price-cost) * 1000 / price) / 10).toFixed(1) + "%";
  return <><h1>Gerencia</h1><ConnectionLabel status={connectivity.data}/><nav className="jump"><a href="#sales">Ventas</a><a href="#inventory">Inventario</a><a href="#quotes">Cotizaciones</a><a href="#margins">Márgenes</a><a href="#purchases">Compras</a></nav>
    {stale && <p role="status">Sin conexión. Los datos pueden estar desactualizados.</p>}
    <section id="sales"><h2>Ventas del servicio</h2><dl className="sales">
      <div><dt>Ingresos</dt><dd>{bs(data.live.revenue)}</dd></div><div><dt>Pedidos</dt><dd>{data.live.orderCount}</dd></div>
      <div><dt>Contribución registrada</dt><dd>{bs(data.live.contribution)}</dd></div>
    </dl><ul>{data.sales.map(s => <li key={s.number} id={`sale-${s.number}`}>Pedido {s.number} · {bs(s.total)}</li>)}</ul>
    <ul aria-label="Porciones vendidas">{data.productsSold.map(p => <li key={p.productId}>{p.qty} × {data.margins.find(m => m.id === p.productId)?.name}</li>)}</ul>
    <details><summary>Antes del inventario inicial</summary><ul>{data.historicalOrders.map(o => <li key={o.id}>{o.id} · Entregado</li>)}</ul></details></section>
    <section id="inventory"><h2>Inventario</h2>{data.batchCoverage !== null && <p>Lotes completos como el actual con el inventario disponible: {data.batchCoverage}</p>}<div className="scroll"><table><thead><tr><th>Insumo</th><th>Disponible</th><th>Mínimo</th><th>Estado</th></tr></thead>
      <tbody>{data.inventory.map(s => <tr key={s.id}><th><a href={`/manager/inventory/${s.id}`}>{s.name}</a></th><td>{s.onHand} {s.unit}</td>
      <td>{s.minimum} {s.unit}</td><td className={s.onHand<s.minimum ? "warning" : ""}>{s.onHand<s.minimum ? "Bajo mínimo" : "Disponible"}</td></tr>)}</tbody></table></div></section>
    <Quotes summary={data} refresh={refresh} onModelCall={() => void connectivity.refresh()}/>
    <section id="margins"><h2>Márgenes por producto</h2><div className="scroll"><table><thead><tr><th>Producto</th><th>Precio</th><th>Costo anterior → actual</th><th>Contribución anterior → actual</th><th>Margen anterior → actual</th></tr></thead>
      <tbody>{data.margins.map(m => <tr key={m.id}><th>{m.name}</th><td>{bs(m.price)}</td><td>{exactBs(m.previousCost)} → {exactBs(m.currentCost)}</td><td>{exactBs(m.price-m.previousCost)} → {exactBs(m.price-m.currentCost)}</td>
      <td>{percent(m.price,m.previousCost)} → {percent(m.price,m.currentCost)}</td></tr>)}</tbody></table></div>
      <p>Contribución del lote a costo anterior {bs(data.live.revenue-data.previousBatchCost)} · A costo actual {bs(data.live.revenue-data.batchCost)} · Envases {bs(data.packagingCost)}</p>
      <PricingPanel/></section>
    <Purchase inventory={data.inventory} onModelCall={() => void connectivity.refresh()}/></>;
}

function Ledger() {
  const id = location.pathname.split("/").at(-1);
  const { data,error } = useResource<{ supply:Supply; opening:number; onHand:number; reconciled:boolean; movements:{ id:number; refId:string; delta:number; balanceAfter:number; kind:string; actorRole:string; at:string; breakdown:{name:string; productId:string; portions:number; qtyPerPortion:number}[] }[]; historicalWaste:{id:string; qty:number}[] }>("/inventory/" + id + "/ledger");
  const [kind,setKind] = useState("");
  if (!data) return <p role="status">{error || "Cargando movimientos…"}</p>;
  return <section><a href="/manager#inventory">Volver a inventario</a><h1>{data.supply.name}</h1>
    <p>{data.onHand} {data.supply.unit} disponibles · {data.reconciled ? "Conciliado" : "Revisar balance"}</p>
    <label>Movimientos<select value={kind} onChange={e => setKind(e.target.value)}><option value="">Todos</option><option value="sale">Ventas</option><option value="receipt">Recepciones</option></select></label>
    <div className="scroll"><table><thead><tr><th>Movimiento</th><th>Cantidad</th><th>Balance</th><th>Rol y fecha</th></tr></thead><tbody>
      <tr><th>Inventario inicial</th><td></td><td>{data.opening}</td><td></td></tr>
      {data.movements.filter(m => !kind || kind === m.kind).map(m => <tr key={m.id}><th>{m.kind === "sale" ? <a href={`/manager#sale-${m.refId}`}>Pedido {m.refId}</a> : m.refId}{m.breakdown.map((line,i) => <small key={i}>{line.portions} × {line.name} · {line.qtyPerPortion} {data.supply.unit}/porción</small>)}</th><td>{m.delta>0 ? "+" : ""}{m.delta}</td><td>{m.balanceAfter}</td><td>{roles[m.actorRole as Role]} · {new Date(m.at).toLocaleString("es-BO")}</td></tr>)}
    </tbody></table></div>
    <details><summary>Merma anterior al inventario inicial</summary><ul>{data.historicalWaste.map(w => <li key={w.id}>{w.id} · {w.qty} {data.supply.unit}</li>)}</ul></details></section>;
}

function Evidence() {
  type Result = {date:string;provider:string;model:string;metrics:{correct:number;total:number;parityPass:number;parityTotal:number;p50ms:number;p95ms:number;schemaFailures:number;groundingFailures:number;estimatedUsd:number|null}};
  const [result,setResult] = useState<Result|null|undefined>();
  const [error,setError] = useState("");
  useEffect(() => {
    fetch("/evidence/results").then(response => {
      if (!response.ok) throw new Error("No se pudo cargar la evaluación.");
      return response.json();
    }).then(setResult).catch(error => setError(error.message));
  },[]);
  return <section><h1>Evaluación</h1>{error && <p role="alert">{error}</p>}
    {result === null && <p>Aún no hay resultados medidos.</p>}
    {result && <><p>{result.model} · {result.provider} · {result.date}</p><table><tbody>
      <tr><th>Casos correctos</th><td>{result.metrics.correct}/{result.metrics.total}</td></tr>
      <tr><th>Paridad con el formulario</th><td>{result.metrics.parityPass}/{result.metrics.parityTotal}</td></tr>
      <tr><th>Errores de esquema y cifras sin respaldo</th><td>{result.metrics.schemaFailures} / {result.metrics.groundingFailures}</td></tr>
      <tr><th>Latencia p50 y p95</th><td>{result.metrics.p50ms} / {result.metrics.p95ms} ms</td></tr>
      <tr><th>Costo estimado</th><td>{result.metrics.estimatedUsd === null ? "Modelo local" : `USD ${result.metrics.estimatedUsd.toFixed(4)}`}</td></tr>
    </tbody></table></>}
  </section>;
}

function App() {
  const [session,setSession] = useState<Role>();
  const [pin,setPin] = useState("");
  const [error,setError] = useState("");
  useEffect(() => { api<{ role:Role }>("/session").then(s => setSession(s.role)).catch(() => {}); },[]);
  return <><header className="top"><a className="brand" href="/">locotOS</a><nav aria-label="Puestos">{Object.entries(roles).map(([route,label]) => <a key={route} href={"/"+route} aria-current={route === activeRole ? "page" : undefined}>{label}</a>)}</nav></header>
    <main>{location.pathname === "/evidence" ? <Evidence/> : !activeRole ? <section><h1>Silpanchería El Valle</h1><p>Elige tu puesto para iniciar el servicio.</p></section>
      : session !== activeRole ? <section className="signin"><h1>{roles[activeRole]}</h1><form onSubmit={async e => {
        e.preventDefault();
        try { await api("/session",{ role:activeRole,pin }); setSession(activeRole); setError(""); }
        catch { setError("No se pudo ingresar. Revisa el PIN y la conexión."); }
      }}><label>PIN de demostración<input autoComplete="current-password" type="password" inputMode="numeric" pattern="[0-9]{4}" required value={pin} onChange={e => setPin(e.target.value)}/></label>
      <button>Ingresar</button></form>{error && <p role="alert">{error}</p>}</section>
      : activeRole === "cashier" ? <Cashier/> : activeRole === "manager" ? location.pathname.includes("/inventory/") ? <Ledger/> : <Manager/> : <Station station={activeRole}/>}</main></>;
}
createRoot(document.getElementById("root")!).render(<App/>);
