import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { formatBs, normalizeQuote } from "../shared/money.js";
import type { Batch, MenuResponse, PricingResult, PurchaseResult, Role, SavedProposal, TicketStatus } from "../shared/contract.js";
import { packagingId, products, suppliers, supplies } from "../shared/seed.js";
import { SupplierOrders } from "./SupplierOrders.js";
import { LanJoin } from "./LanJoin.js";
import { LanguageProvider, useI18n } from "./src/i18n/index.js";
import { cashierMessages } from "./src/i18n/cashier.js";
import wordmark from "./assets/locotos-wordmark.png";
import brandMark from "./assets/locotos-mark.png";
import "./style.css";

const roles: Record<Role, string> = { cashier: "Caja", kitchen: "Cocina", bar: "Bar", manager: "Gerencia" };
const activeRole = (Object.keys(roles) as Role[]).find(role => location.pathname.split("/")[1] === role);
const hosted = import.meta.env.VITE_LOCOTOS_HOSTED === "1";
const bs = (n: number | null) => n === null ? "Sin cotización" : `${formatBs(n)} Bs`;
const exactBs = (n:number) => n % 10_000 === 0 ? bs(n) : `${(n/1_000_000).toFixed(6).replace(/0+$/,"")} Bs`;

class RequestError extends Error {
  constructor(message:string, public status:number, public code?:string, public details?:unknown) { super(message); }
}
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join("");

async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api" + path, body === undefined ? { signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(result.error?.message ?? "Error de conexión",response.status,result.error?.code,result.error?.details);
  return result;
}

function useResource<T>(path: string, eventType?: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setData(await api<T>(path, undefined, hosted ? AbortSignal.timeout(8_000) : undefined));
      setError("");
      if (hosted) setStale(false);
    } catch (error) {
      setError(String(error));
      if (hosted) setStale(true);
    }
  },[path]);
  useEffect(() => {
    void refresh();
    if (hosted) {
      const polling = setInterval(() => void refresh(), 10_000);
      return () => clearInterval(polling);
    }
    const events = new EventSource("/api/events");
    let seenVersion: string | undefined;
    let silence: ReturnType<typeof setTimeout>;
    // The server sends a heartbeat every 5 s; 12 s of silence means this device lost the LAN.
    const alive = () => { setStale(false); clearTimeout(silence); silence = setTimeout(() => setStale(true),12_000); };
    const versionSeen = (version: string) => {
      if (version !== seenVersion) void refresh();
      seenVersion = version;
    };
    events.onmessage = message => {
      alive();
      const event = JSON.parse(message.data);
      if (eventType && event.type !== eventType) return;
      seenVersion = String(event.stateVersion);
      void refresh();
    };
    events.addEventListener("connected", message => { alive(); seenVersion = message.data; void refresh(); });
    events.addEventListener("heartbeat", message => { alive(); versionSeen(message.data); });
    events.onerror = () => setStale(true);
    return () => { clearTimeout(silence); events.close(); };
  },[refresh,eventType]);
  return { data,error,stale,refresh };
}

type Payload = { mode: "table"|"takeaway"; table?: number; lines: { productId: string; qty: number }[]; idempotencyKey: string };
const pendingSalePointer = "cashier-pending-sale";
const pendingSaleKey = (id: string) => `pending-sale:${id}`;
const saleRequest = <T,>(path:string, body?:unknown) => api<T>(path,body,AbortSignal.timeout(10_000));
function saleKey() {
  // randomUUID requires HTTPS, whereas rehearsals serve plain HTTP on the LAN.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2,"0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}
type Shortage = { supplyId:string; needed:number; available:number };
type Accepted = { number:number; total:number };
type Order = Accepted & { mode:string; table:number|null; status:"open"|"ready"|"delivered"; tickets:{ station:"kitchen"|"bar"; status:TicketStatus }[] };
const supplyById = (id:string) => supplies.find(s => s.id === id)!;
type CashierFailure = "insufficientStock" | "forbidden" | "conflictingKey" | "rejected" | "retry" | "storageError" | "deliveryError";

function Cashier() {
  const { language,messages,money,quantity,productName,supplyName } = useI18n();
  const copy = cashierMessages[language];
  const { table: tableLabel,takeaway,empty } = messages.station;
  const { data,error,stale,refresh } = useResource<MenuResponse>("/menu","stock.changed");
  const orders = useResource<Order[]>("/sales");
  const [pending,setPending] = useState<Payload | null>(() => {
    try {
      const pointer = sessionStorage.getItem(pendingSalePointer);
      if (pointer) {
        const saved = localStorage.getItem(pendingSaleKey(pointer));
        return saved ? JSON.parse(saved).payload : null;
      }
      return JSON.parse(localStorage.getItem("pending-sale") ?? "null");
    } catch { return null; }
  });
  const [mode,setMode] = useState(pending?.mode ?? "table");
  const [table,setTable] = useState(pending?.table ?? 1);
  const [qty,setQty] = useState<Record<string,number>>(() => Object.fromEntries(
    pending?.lines.map(line => [line.productId,line.qty]) ?? [],
  ));
  const [result,setResult] = useState<Accepted | CashierFailure>();
  const [shortages,setShortages] = useState<Shortage[]>([]);
  const [busy,setBusy] = useState(false);
  const inFlight = useRef(false);
  const selected = (data?.products ?? []).filter(p => qty[p.id] > 0);
  const lines = selected.map(p => ({ productId: p.id, qty: qty[p.id] }));
  const exceedsAvailability = data?.products.some(p => (qty[p.id] ?? 0) > p.availability[mode].portions);
  const total = (data?.products ?? []).reduce((sum,p) => sum + (qty[p.id] ?? 0) * p.price,0);
  const containers = mode === "takeaway" ? (data?.products ?? []).filter(p => p.station === "kitchen").reduce((sum,p) => sum + (qty[p.id] ?? 0),0) : 0;
  const short = new Set(shortages.map(line => line.supplyId));
  const send = useCallback(async (payload: Payload, recover: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true);
    const settle = () => {
      localStorage.removeItem(pendingSaleKey(payload.idempotencyKey));
      sessionStorage.removeItem(pendingSalePointer);
      try {
        const legacy = JSON.parse(localStorage.getItem("pending-sale") ?? "null");
        if (legacy?.idempotencyKey === payload.idempotencyKey) localStorage.removeItem("pending-sale");
      } catch {
        // A malformed legacy record cannot be restored.
      }
      setPending(null);
    };
    const confirm = async () => {
      // The sale may have committed before the response was lost.
      if (recover) {
        try { return await saleRequest<Accepted>("/sales/by-key/" + encodeURIComponent(payload.idempotencyKey)); }
        catch (error) { if (!(error instanceof RequestError) || error.status !== 404) throw error; }
      }
      return saleRequest<Accepted>("/sales",payload);
    };
    try {
      const sale = await confirm();
      settle(); setQty({}); setShortages([]);
      setResult(sale);
      void orders.refresh();
    } catch (err) {
      if (err instanceof RequestError && [403,409,422].includes(err.status)) {
        settle();
        if (err.code === "INSUFFICIENT_STOCK") {
          setShortages(err.details as Shortage[]);
          setResult("insufficientStock");
          void refresh();
        } else if (err.status === 403) setResult("forbidden");
        else if (err.code === "IDEMPOTENCY_KEY_REUSED") setResult("conflictingKey");
        else setResult("rejected");
      } else {
        setResult("retry");
      }
    } finally { inFlight.current = false; setBusy(false); }
  },[orders.refresh,refresh]);
  useEffect(() => {
    if (!pending) return;
    const retry = () => { void send(pending,true); };
    retry();
    window.addEventListener("online",retry);
    const interval = window.setInterval(retry,5000);
    return () => { window.removeEventListener("online",retry); window.clearInterval(interval); };
  },[pending,send]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending || inFlight.current || exceedsAvailability) return;
    const payload: Payload = { mode, table: mode === "table" ? table : undefined, lines, idempotencyKey: saleKey() };
    try {
      sessionStorage.setItem(pendingSalePointer,payload.idempotencyKey);
      localStorage.setItem(pendingSaleKey(payload.idempotencyKey),JSON.stringify({ payload, createdAt:Date.now() }));
    }
    catch { setResult("storageError"); return; }
    setResult(undefined); setShortages([]);
    setPending(payload);
    void send(payload,false);
  }
  const updateQty = (id:string, amount:number) => setQty(previous => ({ ...previous,[id]:amount }));
  return <section className="cashier-workspace"><div className="page-heading">
    <h1>{copy.heading}</h1><a className="cart-jump" href="#order-summary">{copy.cart} ↓</a>
    </div>{stale && <p className="notice" role="status">{copy.offline}</p>}{error && <p className="notice" role="alert">{copy.menuError}</p>}
    <form className="cashier-layout" onSubmit={submit}>
      <div className="panel menu-panel">
      <fieldset disabled={busy || !!pending}><legend>{copy.service}</legend><div className="fields">
        <label>{copy.mode}<select value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="table">{copy.dineIn}</option><option value="takeaway">{takeaway}</option></select></label>
        {mode === "table" && <label>{copy.table}<input type="number" min="1" max="20" required value={table} onChange={e => setTable(e.target.valueAsNumber)}/></label>}
      </div>
      <h2>{copy.menu}</h2>
      {data && <p className="muted">{copy.availability}</p>}
      <ul className="rows menu-list">{data?.products.map(p => {
        const { portions, limitingSupplyId, onHand } = p.availability[mode];
        const supply = supplyById(limitingSupplyId);
        const amount = qty[p.id] ?? 0;
        const name = productName(p.id,p.name);
        const tooMany = amount > portions;
        const warningId = `portion-warning-${p.id}`;
        const hasShortage = qty[p.id] > 0 && (p.recipe.some(line => short.has(line.supplyId))
          || (mode === "takeaway" && p.station === "kitchen" && short.has(packagingId)));
        return <li key={p.id} className={hasShortage ? "warning" : undefined}>
          <div className="product"><div><strong>{name}</strong><small className="product-price">{money(p.price)}</small>
            <small className="stock-info"><span className={`stock-pill ${portions === 0 ? "stock-sold-out" : portions <= 5 ? "stock-low" : ""}`}>
              {portions === 0 ? copy.soldOut : copy.remaining(quantity(portions))}
            </span><span>{copy.limit(supplyName(supply.id,supply.name.toLowerCase()), `${quantity(onHand)} ${copy.units[supply.unit]}`)}</span></small></div>
            <div className="stepper">
            <button type="button" aria-label={copy.removeOne(name)} disabled={amount <= 0} onClick={() => updateQty(p.id,Math.max(0,amount - 1))}>−</button>
            <input type="number" inputMode="numeric" min="0" max="500" step="1" value={qty[p.id] ?? ""} placeholder="0"
              aria-label={copy.itemQuantity(name)} disabled={portions === 0 && !amount} aria-invalid={tooMany || undefined}
              aria-describedby={tooMany ? warningId : undefined}
              onChange={e => updateQty(p.id,Number(e.target.value))}/>
            <button type="button" aria-label={copy.addOne(name)} disabled={amount >= Math.min(portions,500)} onClick={() => updateQty(p.id,amount + 1)}>+</button>
          </div></div>
          {tooMany && <small id={warningId} role="alert">{copy.tooMany(quantity(qty[p.id]),quantity(portions))}</small>}
        </li>;
      })}</ul></fieldset></div>
      <aside className="panel cart-panel" id="order-summary" tabIndex={-1}>
      <h2>{copy.cart}</h2>
      {selected.length ? <ul className="rows cart-lines">{selected.map(p => <li key={p.id}>
        <span>{quantity(qty[p.id])} × {productName(p.id,p.name)}</span><strong>{money(qty[p.id] * p.price)}</strong>
      </li>)}</ul> : <p className="muted">{copy.emptyCart}</p>}
      {containers > 0 && <p className="muted">{copy.containers(quantity(containers))}</p>}
      {pending && <p role="status">{copy.pending(quantity(pending.lines.reduce((sum,line) => sum + line.qty,0)))}</p>}
      <p className="cart-total"><strong>{copy.total(money(total))}</strong></p>
      {shortages.length > 0 && <ul role="alert">{shortages.map(line => {
        const supply = supplyById(line.supplyId);
        const unit = copy.units[supply.unit];
        return <li key={line.supplyId}>{copy.shortage(supplyName(supply.id,supply.name.toLowerCase()),`${quantity(line.needed)} ${unit}`,`${quantity(line.available)} ${unit}`)}</li>;
      })}</ul>}
      <button className="primary-wide" disabled={busy || !!pending || !lines.length || exceedsAvailability}>{pending ? copy.confirming : copy.confirm}</button>
      {result && <p className={`notice ${typeof result === "string" ? "" : "notice-success"}`} role="status">{typeof result === "string" ? copy[result] : copy.confirmed(String(result.number),money(result.total))}</p>}
      </aside>
    </form>
    <section className="panel accepted-panel">
    <h2>{copy.accepted}</h2>
    {orders.error && <p role="alert">{copy.ordersError}</p>}
    {orders.data?.every(order => order.status === "delivered") && <p>{empty}</p>}
    <ul className="rows accepted-orders">{orders.data?.filter(order => order.status !== "delivered").map(order => <li key={order.number}>
      <span>{messages.station.order(String(order.number))} · {order.table ? tableLabel(quantity(order.table)) : takeaway} · {copy.status[order.status]}
        <small>{order.tickets.map(t => `${messages.shell.roles[t.station]}: ${messages.station.status[t.status]}`).join(" · ")}</small></span>
      {order.status === "ready" && <button disabled={busy} onClick={() => void api(`/sales/${order.number}/deliver`,{}).then(orders.refresh,() => setResult("deliveryError"))}>{copy.deliver}</button>}
    </li>)}</ul></section></section>;
}

type Ticket = { id:number; saleNumber:number; status:TicketStatus; mode:"table"|"takeaway"; table:number|null; pendingAt:string; lines:{ qty:number; name:string }[] };
const nextStatus = { pending:"in_preparation", in_preparation:"ready" } as const;
function Station({ station }: { station:"kitchen"|"bar" }) {
  const { messages, productName, quantity } = useI18n();
  const copy = messages.station;
  const { data,error,stale,refresh } = useResource<Ticket[]>("/tickets?station=" + station);
  const [failure,setFailure] = useState<"changedTicket" | "forbidden" | "missingTicket" | "transitionError">();
  const [busy,setBusy] = useState<number>();
  const [undo,setUndo] = useState<{ id:number; from:TicketStatus; to:TicketStatus }>();
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()),60_000);
    return () => clearInterval(timer);
  },[]);
  useEffect(() => {
    if (!undo) return;
    const expire = setTimeout(() => setUndo(undefined),10_000);
    return () => clearTimeout(expire);
  },[undo]);
  async function move(id:number, expectedStatus:TicketStatus, to:TicketStatus, undoable:boolean) {
    setBusy(id); setFailure(undefined);
    try { await api(`/tickets/${id}/transition`,{ to,expectedStatus }); setUndo(undoable ? { id,from:expectedStatus,to } : undefined); }
    catch (err) {
      if (err instanceof RequestError && err.code === "INVALID_TRANSITION") setFailure("changedTicket");
      else if (err instanceof RequestError && err.status === 403) setFailure("forbidden");
      else if (err instanceof RequestError && err.status === 404) setFailure("missingTicket");
      else setFailure("transitionError");
    }
    finally { setBusy(undefined); await refresh(); }
  }
  const card = (ticket: Ticket) => {
    const { status } = ticket;
    const minutes = Math.max(0,Math.floor((now - Date.parse(ticket.pendingAt)) / 60_000));
    const number = String(ticket.saleNumber);
    const action = status === "pending" ? copy.start : copy.markReady;
    return <article className="ticket" key={ticket.id}><header><h3>{copy.order(number)}</h3><span className={`ticket-status ${status}`}>{copy.status[status]}</span></header>
    <p>{ticket.mode === "table" && ticket.table !== null ? copy.table(quantity(ticket.table)) : copy.takeaway} · {copy.elapsed(quantity(minutes))}</p>
    <ul>{ticket.lines.map((line,i) => {
      const id = products.find(product => product.name === line.name)?.id;
      return <li key={i}>{quantity(line.qty)} × {id ? productName(id,line.name) : line.name}</li>;
    })}</ul>
    {status !== "ready" && <button className="primary-wide" aria-label={copy.actionForOrder(action,number)} disabled={stale || busy !== undefined} onClick={() => void move(ticket.id,status,nextStatus[status],true)}>
      {action}</button>}
    {undo?.id === ticket.id && <button className="secondary" aria-label={copy.undoOrder(number)} disabled={stale || busy !== undefined} onClick={() => void move(ticket.id,undo.to,undo.from,false)}>{copy.undo}</button>}
  </article>;
  };
  const ready = data?.filter(ticket => ticket.status === "ready") ?? [];
  const active = data?.filter(ticket => ticket.status !== "ready") ?? [];
  return <section className="station-workspace"><h1>{copy.heading[station]}</h1>
    {stale && <p role="status">{copy.offline}</p>}
    {(failure || error) && <p role="alert">{failure ? copy[failure] : copy.loadError}</p>}
    {data?.length === 0 && <p className="panel empty-state">{copy.empty}</p>}
    {active.length > 0 && <section className="ticket-lane"><h2>{copy.activeHeading} <span>{quantity(active.length)}</span></h2><div className="tickets">{active.map(card)}</div></section>}
    {ready.length > 0 && <section className="ticket-lane"><h2>{copy.readyHeading} <span>{quantity(ready.length)}</span></h2><div className="tickets">{ready.map(card)}</div></section>}
  </section>;
}

type Supply = { id:string; name:string; unit:string; supplierId:string; unitCost:number|null; onHand:number; minimum:number };
type Summary = {
  live:{ orderCount:number; revenue:number; contribution:number };
  inventory:(Supply & { reconciled:boolean })[]; suppliers:{ id:string; name:string }[];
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
const receiptDefaults = (result: Plan) => Object.fromEntries(result.requirements.filter(line => line.toBuy).map(line => [line.supplyId,line.toBuy]));
function planChanges(before:Plan, after:Plan, { messages, money, quantity, supplyName }: ReturnType<typeof useI18n>) {
  const lines = after.requirements.flatMap(line => {
    const old = before.requirements.find(r => r.supplyId === line.supplyId);
    if (!old?.toBuy && !line.toBuy || old?.toBuy === line.toBuy && old.lineCost === line.lineCost && old.supplierId === line.supplierId) return [];
    const { name,unit } = supplyById(line.supplyId);
    const supplierName = (id?:string) => suppliers.find(supplier => supplier.id === id)?.name ?? id;
    const supplierChange = old?.supplierId !== line.supplierId ? ` · ${supplierName(old?.supplierId)} → ${supplierName(line.supplierId)}` : "";
    return [`${supplyName(line.supplyId,name)} · ${quantity(old?.toBuy ?? 0)} → ${quantity(line.toBuy)} ${unit} · ${money(old?.lineCost ?? 0)} → ${money(line.lineCost)}${supplierChange}`];
  });
  return [`${messages.purchase.total} · ${money(before.total)} → ${money(after.total)}`,...lines];
}
type PlanInput = { orderNumbers?:number[]; batch?:Batch; budgetBs:string|null; endAboveMinimum:boolean };

function PurchaseReview({ result, method, input, inventory }: { result:Plan; method:Method; input:PlanInput; inventory:Supply[] }) {
  const { messages, money, quantity, productName, supplyName } = useI18n();
  const copy = messages.purchase;
  const assumptions: Readonly<Record<string, string | undefined>> = copy.assumptions;
  const supply = (id:string) => inventory.find(s => s.id === id);
  return <div aria-live="polite">
    <h3>{copy.batchTotal} · {money(result.total)}</h3>
    <p>{copy.method[method]} · {result.feasible ? copy.feasible : copy.infeasible} · {copy.budget} {result.budget === null ? copy.unlimited : money(result.budget)} · {input.endAboveMinimum ? copy.keepMinimum : copy.belowMinimum}</p>
    {method !== "form" && input.batch && <details><summary>{copy.interpreted}</summary><ul>
      {input.batch.map((line,index) => <li key={index}>{quantity(line.qty)} × {productName(line.productId,products.find(product => product.id === line.productId)?.name ?? line.productId)} · {line.mode === "table" ? copy.dineIn : messages.station.takeaway}</li>)}
    </ul></details>}
    {result.shortfall !== null && <p>{copy.shortfall(money(result.shortfall))}</p>}
    {result.remaining !== null && <p>{copy.remaining(money(result.remaining))}</p>}
    {result.requirements.some(line => line.toBuy > 0) ? <div className="scroll"><table>
      <thead><tr><th>{copy.item}</th><th>{copy.supplier}</th><th>{copy.qty}</th><th>{copy.unitCost}</th><th>{copy.subtotal}</th></tr></thead>
      <tbody>{result.requirements.filter(line => line.toBuy > 0).map(line => {
        const item = supply(line.supplyId);
        return <tr key={line.supplyId}>
          <th>{supplyName(line.supplyId,item?.name ?? line.supplyId)}</th>
          <td>{suppliers.find(supplier => supplier.id === line.supplierId)?.name ?? line.supplierId}</td>
          <td>{quantity(line.toBuy)} {item?.unit}</td>
          <td>{line.unitCost === null ? money(null) : `${money(line.unitCost,"exact")}/${item?.unit}`}</td>
          <td>{money(line.lineCost)}</td>
        </tr>;
      })}</tbody>
    </table></div> : <p>{copy.noPurchases}</p>}
    <p>{copy.replenish} <strong>{money(result.replenishment.total)}</strong>. {result.replenishment.coversBatch ? copy.covers : copy.noCoverage}</p>
    {result.replenishment.missing.length > 0 && <ul>{result.replenishment.missing.map(line => <li key={line.supplyId}>{copy.shortage(`${quantity(line.short)} ${supply(line.supplyId)?.unit ?? ""}`,supplyName(line.supplyId,supply(line.supplyId)?.name ?? line.supplyId))}</li>)}</ul>}
    {result.warnings.length > 0 && <ul>{result.warnings.map(warning => <li key={warning.supplyId}>{copy.missingQuote(supplyName(warning.supplyId,supply(warning.supplyId)?.name ?? warning.supplyId))}</li>)}</ul>}
    <details><summary>{copy.assumptionsHeading}</summary><ul>{result.assumptions.map(assumption => <li key={assumption}>{assumptions[assumption] ?? assumption}</li>)}</ul></details>
  </div>;
}

type AssistantReply = {
  kind:string; conversationId:string; message:string; provider?:string;
  fields:{ orderNumbers:number[]|null; batch:Batch|null; budgetBs:string|null; endAboveMinimum:boolean|null };
  result?:Plan;
  pricing?:PricingResult;
};

function Purchase({ inventory, sales, onModelCall }: { inventory:Supply[]; sales:Summary["sales"]; onModelCall:() => void }) {
  const i18n = useI18n();
  const { messages, money, productName, supplyName } = i18n;
  const copy = messages.purchase;
  const [orders,setOrders] = useState<number[]>();
  const [budget,setBudget] = useState("80");
  const [minimum,setMinimum] = useState(false);
  const [batch,setBatch] = useState<Batch>();
  const [autoCalculate,setAutoCalculate] = useState(true);
  const [calculateRequest,setCalculateRequest] = useState(0);
  const [review,setReview] = useState<{ result:Plan; input:PlanInput; method:Method }>();
  const [proposal,setProposal] = useState<{ id:string; status:SavedProposal["status"]; inputVersion:number; receiptKey:string }>();
  const [received,setReceived] = useState<Record<string,number>>({});
  const [previousResult,setPreviousResult] = useState<Plan>();
  const [error,setError] = useState<unknown>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [reply,setReply] = useState<AssistantReply>();
  const saved = useResource<SavedProposal[]>("/purchase-proposals");
  const selectedOrders = orders ?? sales.map(sale => sale.number);
  const resumeProposal = (saved: SavedProposal) => {
    setAutoCalculate(false);
    setBudget(saved.input.budgetBs ?? "");
    setMinimum(saved.input.endAboveMinimum);
    if ("batch" in saved.input) setBatch(saved.input.batch);
    else { setOrders(saved.input.orderNumbers); setBatch(undefined); }
    setReview({ result:saved.result,input:saved.input,method:saved.method });
    setProposal({ id:saved.id,status:saved.status,inputVersion:saved.result.inputVersion,receiptKey:`receipt-${saved.id}` });
    setReceived(receiptDefaults(saved.result));
    setPreviousResult(saved.previousResult ?? undefined);
    setError(undefined);
  };
  const editForm = () => {
    setAutoCalculate(true);
    setProposal(undefined);
    setReview(undefined);
    setPreviousResult(undefined);
    setError(undefined);
    setCalculateRequest(n => n + 1);
  };
  const validBatch = batch ? batch.every(line => Number.isInteger(line.qty) && line.qty >= 1 && line.qty <= 500) : selectedOrders.length > 0;
  const validBudget = !budget || /^\d{1,8}(\.\d{1,6})?$/.test(budget);
  const formInput = validBatch && validBudget ? JSON.stringify({
    ...(batch ? {batch} : {orderNumbers:selectedOrders}), budgetBs:budget || null, endAboveMinimum:minimum,
  }) : null;
  useEffect(() => {
    if (!autoCalculate || !formInput) return;
    const input = JSON.parse(formInput) as PlanInput;
    const request = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await api<Plan>("/purchase-plans/calculate",input,request.signal);
        if (!request.signal.aborted) setReview({ result,input,method:"form" });
      } catch (error) {
        if (!request.signal.aborted) setError(error);
      }
    },300);
    return () => { clearTimeout(timer); request.abort(); };
  },[autoCalculate,formInput,calculateRequest]);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true); setError(undefined);
    try { await action(); } catch (error) { setError(error); }
    finally { setBusy(false); }
  };
  const supply = (id:string) => inventory.find(s => s.id === id);
  const result = review?.result;
  const changes = previousResult && result ? planChanges(previousResult,result,i18n) : [];
  const requestMessages: Readonly<Record<string,string | undefined>> = copy.errors;
  const errorMessage = error instanceof RequestError ? requestMessages[error.code ?? ""] ?? copy.actionError : copy.actionError;
  return <section id="purchases"><h2>{copy.heading}</h2>
    <form onSubmit={e => {
      e.preventDefault();
      void perform(async () => {
        const answer = await api<AssistantReply>("/assistant/messages",{ text:message,conversationId:reply?.conversationId });
        setReply(answer); setMessage(""); onModelCall();
        if (answer.kind === "fallback" || answer.result) {
          if (answer.fields.orderNumbers) { setOrders(answer.fields.orderNumbers); setBatch(undefined); }
          else if (answer.fields.batch) setBatch(answer.fields.batch);
          if (answer.fields.budgetBs !== null) setBudget(answer.fields.budgetBs);
          if (answer.fields.endAboveMinimum !== null) setMinimum(answer.fields.endAboveMinimum);
        }
        if (answer.result && answer.fields.batch && answer.fields.endAboveMinimum !== null) {
          setAutoCalculate(false);
          setReview({ result:answer.result,method:answer.provider === "ollama" ? "assistant-local" : "assistant",
            input:{ batch:answer.fields.batch,budgetBs:answer.fields.budgetBs,endAboveMinimum:answer.fields.endAboveMinimum } });
          setProposal(undefined); setPreviousResult(undefined);
        }
        if (answer.kind === "fallback") {
          editForm();
          document.querySelector<HTMLInputElement>("#purchase-budget")?.focus();
        }
      });
    }}><label>{copy.assistant}<textarea required maxLength={10000} value={message} onChange={e=>setMessage(e.target.value)} placeholder={copy.prompt}/></label>
      <button disabled={busy}>{copy.send}</button></form>
    {reply?.message && <p role="status">{reply.message}</p>}
    {reply?.pricing && <PricingTable result={reply.pricing}/>}
    <form onSubmit={e => {
      e.preventDefault();
      if (formInput) editForm();
    }}><fieldset disabled={busy}>
      <legend>{copy.batchBudget}</legend>
      <label>{copy.batchSource}<select value={batch ? "custom" : "orders"} onChange={e => {
        setBatch(e.target.value === "custom" ? [{ productId:products[0].id,qty:1,mode:"table" }] : undefined);
        editForm();
      }}><option value="orders">{copy.repeat}</option><option value="custom">{copy.custom}</option></select></label>
      {batch ? <div>
        {batch.map((line,index) => {
          const updateLine = (change: Partial<Batch[number]>) => {
            setBatch(batch.map((item,i) => i === index ? { ...item,...change } : item));
            editForm();
          };
          return <div className="fields" key={index}>
            <label>{copy.product}<select value={line.productId} onChange={e => updateLine({ productId:e.target.value })}>
              {products.map(product => <option key={product.id} value={product.id}>{productName(product.id,product.name)}</option>)}
            </select></label>
            <label>{copy.qty}<input type="number" min="1" max="500" required value={line.qty || ""} onChange={e => updateLine({ qty:e.target.valueAsNumber || 0 })}/></label>
            <label>{copy.service}<select value={line.mode} onChange={e => updateLine({ mode:e.target.value === "table" ? "table" : "takeaway" })}>
              <option value="table">{copy.dineIn}</option><option value="takeaway">{messages.station.takeaway}</option>
            </select></label>
            <button type="button" disabled={batch.length === 1} onClick={() => { setBatch(batch.filter((_,i) => i !== index)); editForm(); }}>{copy.remove}</button>
          </div>;
        })}
        <button type="button" disabled={batch.length >= 100} onClick={() => {
          setBatch([...batch,{ productId:products[0].id,qty:1,mode:"table" }]); editForm();
        }}>{copy.add}</button>
      </div> : <div className="fields">
        {sales.length === 0 && <p>{copy.emptyOrders}</p>}
        {sales.map(({ number }) => <label key={number} className="check"><input type="checkbox" checked={selectedOrders.includes(number)}
          onChange={e => { setOrders(e.target.checked ? [...selectedOrders,number] : selectedOrders.filter(n => n !== number)); editForm(); }}/> {messages.station.order(String(number))}</label>)}
      </div>}
      <div className="fields">
        <label>{copy.budget} (Bs)<input id="purchase-budget" type="number" min="0" step="0.01" value={budget} onChange={e => { setBudget(e.target.value); editForm(); }}/></label>
        <label className="check"><input type="checkbox" checked={!minimum} onChange={e => { setMinimum(!e.target.checked); editForm(); }}/> {copy.allowBelow}</label>
      </div>
      <button disabled={!formInput}>{copy.calculate}</button>
    </fieldset></form>
    {saved.error && <p role="alert">{copy.loadError}</p>}
    {saved.data && saved.data.length > 0 && <details open={!proposal}><summary>{copy.saved}</summary><ul>
      {saved.data.map(item => <li key={item.id}><button type="button" disabled={busy} onClick={() => resumeProposal(item)}>
        {copy.status[item.status]} · {money(item.result.total)} · {copy.method[item.method]} · {item.id.slice(0,8)}
      </button></li>)}
    </ul></details>}
    {error != null && <p role="alert">{errorMessage}</p>}
    {result && review && <div>
      <PurchaseReview result={result} method={review.method} input={review.input} inventory={inventory}/>
      {result.feasible && result.requirements.some(line => line.toBuy > 0) && !proposal && <button disabled={busy} onClick={() => void perform(async () => {
        const saved = await api<{ id:string }>("/purchase-proposals",{ input:review.input,inputVersion:result.inputVersion,method:review.method });
        setAutoCalculate(false);
        setProposal({ id:saved.id,status:"draft",inputVersion:result.inputVersion,receiptKey:`receipt-${saved.id}` });
      })}>{copy.save}</button>}
      {changes.length > 0 && <div role="alert"><p>{copy.readyToApprove}</p><ul>{changes.map(change => <li key={change}>{change}</li>)}</ul></div>}
      {(proposal?.status === "draft" || proposal?.status === "stale") && result.feasible && result.requirements.some(line => line.toBuy > 0) && <button disabled={busy} onClick={() => void perform(async () => {
        try {
          const approved = await api<{status:"approved"|"received"}>(`/purchase-proposals/${proposal.id}/approve`,{ inputVersion:proposal.inputVersion });
          setPreviousResult(undefined);
          setReceived(receiptDefaults(result));
          setProposal({ ...proposal,status:approved.status });
        } catch (err) {
          if (!(err instanceof RequestError) || err.code !== "STALE_INPUTS") throw err;
          const latest = (err.details as { result:Plan }).result;
          setPreviousResult(result);
          setReview({ ...review,result:latest });
          setProposal({ ...proposal,status:"stale",inputVersion:latest.inputVersion });
        }
      })}>{copy.approve}</button>}
      {proposal?.status === "approved" && <SupplierOrders key={proposal.id} proposalId={proposal.id} result={result} inventory={inventory}/>}
      {proposal?.status === "approved" && <form onSubmit={e => {
        e.preventDefault();
        void perform(async () => {
          await api(`/purchase-proposals/${proposal.id}/receive`,{ idempotencyKey:proposal.receiptKey,
            lines:Object.entries(received).map(([supplyId,qtyReceived]) => ({ supplyId,qtyReceived })) });
          setProposal({ ...proposal,status:"received" });
        });
      }}><p>{copy.receiptHelp}</p><div className="fields">
        {Object.entries(received).map(([supplyId,qty]) => <label key={supplyId}>{supplyName(supplyId,supply(supplyId)?.name ?? supplyId)} ({supply(supplyId)?.unit})
          <input type="number" min="0" step="1" required value={qty} onChange={e => setReceived({ ...received,[supplyId]:e.target.valueAsNumber })}/></label>)}
      </div><button disabled={busy}>{copy.receive}</button></form>}
      {proposal?.status === "received" && <p>{copy.received}</p>}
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
  const { messages:{ shell },money,quantity } = useI18n();
  const { data,error,stale,refresh } = useResource<Summary>("/manager/summary");
  const connectivity = useResource<Connectivity>("/connectivity");
  if (!data) return <p role="status">{error || "Cargando gerencia…"}</p>;
  const purchase = <Purchase inventory={data.inventory} sales={data.sales} onModelCall={() => void connectivity.refresh()}/>;
  if (location.pathname === "/manager/purchase") return <div className="manager-workspace">
    <div className="page-heading"><h1>{shell.purchases}</h1><a className="button-link" href="/manager">{shell.backToManager}</a></div><ConnectionLabel status={connectivity.data}/>
    {stale && <p role="status">Sin conexión. Los datos pueden estar desactualizados.</p>}
    {purchase}
  </div>;
  const percent = (price:number,cost:number) => (Math.round((price-cost) * 1000 / price) / 10).toFixed(1) + "%";
  return <div className="manager-workspace"><div className="page-heading"><h1>{shell.roles.manager}</h1><a className="button-link" href="/manager/purchase">{shell.openPurchases}</a></div><ConnectionLabel status={connectivity.data}/><nav className="jump"><a href="#sales">Ventas</a><a href="#inventory">Inventario</a><a href="#quotes">Cotizaciones</a><a href="#margins">Márgenes</a><a href="#purchases">{shell.purchases}</a>{!hosted && <a href="#lan-joins">Conectar dispositivos</a>}</nav>
    {stale && <p role="status">Sin conexión. Los datos pueden estar desactualizados.</p>}
    <section id="sales"><h2>Ventas del servicio</h2><dl className="sales">
      <div><dt>Ingresos</dt><dd>{money(data.live.revenue)}</dd></div><div><dt>Pedidos</dt><dd>{quantity(data.live.orderCount)}</dd></div>
      <div><dt>Contribución registrada</dt><dd>{money(data.live.contribution)}</dd></div>
    </dl><ul>{data.sales.map(s => <li key={s.number} id={`sale-${s.number}`}>Pedido {s.number} · {bs(s.total)}</li>)}</ul>
    <ul aria-label="Porciones vendidas">{data.productsSold.map(p => <li key={p.productId}>{p.qty} × {data.margins.find(m => m.id === p.productId)?.name}</li>)}</ul>
    <details><summary>Pedidos anteriores al inventario inicial</summary><p>Registros históricos; no se descuentan del inventario inicial.</p><ul>{data.historicalOrders.map(o => <li key={o.id}>{o.id} · Entregado</li>)}</ul></details></section>
    <section id="inventory"><h2>Inventario</h2>{data.batchCoverage !== null && <p>Lotes completos como el actual con el inventario disponible: {data.batchCoverage}</p>}<div className="scroll"><table><thead><tr><th>Insumo</th><th>Disponible</th><th>Mínimo</th><th>Estado</th><th>Conciliación</th></tr></thead>
      <tbody>{data.inventory.map(s => <tr key={s.id}><th><a href={`/manager/inventory/${s.id}`}>{s.name}</a></th><td>{s.onHand} {s.unit}</td>
      <td>{s.minimum} {s.unit}</td><td className={s.onHand<s.minimum ? "warning" : ""}>{s.onHand<s.minimum ? "Bajo mínimo" : "Disponible"}</td><td><a href={`/manager/inventory/${s.id}`}>{s.reconciled ? "✓ Conciliado" : "⚠ Revisar balance"}</a></td></tr>)}</tbody></table></div></section>
    <Quotes summary={data} refresh={refresh} onModelCall={() => void connectivity.refresh()}/>
    <section id="margins"><h2>Márgenes por producto</h2><div className="scroll"><table><thead><tr><th>Producto</th><th>Precio</th><th>Costo anterior → actual</th><th>Contribución anterior → actual</th><th>Margen anterior → actual</th></tr></thead>
      <tbody>{data.margins.map(m => <tr key={m.id}><th>{m.name}</th><td>{bs(m.price)}</td><td>{exactBs(m.previousCost)} → {exactBs(m.currentCost)}</td><td>{exactBs(m.price-m.previousCost)} → {exactBs(m.price-m.currentCost)}</td>
      <td>{percent(m.price,m.previousCost)} → {percent(m.price,m.currentCost)}</td></tr>)}</tbody></table></div>
      <p>Contribución del lote a costo anterior {bs(data.live.revenue-data.previousBatchCost)} · A costo actual {bs(data.live.revenue-data.batchCost)} · Envases {bs(data.packagingCost)}</p>
      <PricingPanel/></section>
    {purchase}
    {!hosted && <LanJoin roles={shell.roles}/>}</div>;
}

function Ledger() {
  const id = location.pathname.split("/").at(-1);
  const { data,error } = useResource<{ supply:Supply; opening:number; onHand:number; reconciled:boolean; movements:{ id:number; refId:string; delta:number; balanceAfter:number; kind:string; actorRole:string; at:string; breakdown:{name:string; productId:string; portions:number; qtyPerPortion:number}[] }[]; historicalWaste:{id:string; qty:number}[] }>("/inventory/" + id + "/ledger");
  const history = useResource<Summary>("/manager/summary");
  const [kind,setKind] = useState("");
  if (!data) return <p role="status">{error || "Cargando movimientos…"}</p>;
  return <section className="panel ledger"><a href="/manager#inventory">Volver a inventario</a><h1>{data.supply.name}</h1>
    <p>{data.onHand} {data.supply.unit} disponibles · {data.reconciled ? "✓ Conciliado" : "⚠ Revisar balance"}</p>
    <p>Inventario inicial + movimientos = disponible: {data.opening} {data.supply.unit} {data.movements.reduce((sum,m) => sum + m.delta,0) < 0 ? "−" : "+"} {Math.abs(data.movements.reduce((sum,m) => sum + m.delta,0))} {data.supply.unit} = {data.onHand} {data.supply.unit}</p>
    <label>Movimientos<select value={kind} onChange={e => setKind(e.target.value)}><option value="">Todos</option><option value="sale">Ventas</option><option value="receipt">Recepciones</option><option value="waste">Mermas</option><option value="adjustment">Ajustes</option></select></label>
    <div className="scroll"><table><thead><tr><th>Movimiento</th><th>Cantidad</th><th>Balance</th><th>Rol y fecha</th></tr></thead><tbody>
      <tr><th>Inventario inicial</th><td>—</td><td>{data.opening} {data.supply.unit}</td><td>—</td></tr>
      {data.movements.filter(m => !kind || kind === m.kind).map(m => <tr key={m.id}><th>{m.kind === "sale" ? <a href={`/manager#sale-${m.refId}`}>Pedido {m.refId}</a> : `${m.kind === "receipt" ? "Recepción" : m.kind === "waste" ? "Merma" : "Ajuste"} · ${m.refId}`}{m.breakdown.map((line,i) => <small key={i}>{line.portions} × {line.name} · {line.qtyPerPortion} {data.supply.unit}/porción</small>)}</th><td>{m.delta>0 ? "+" : ""}{m.delta} {data.supply.unit}</td><td>{m.balanceAfter} {data.supply.unit}</td><td>{roles[m.actorRole as Role]} · {new Date(m.at).toLocaleString("es-BO")}</td></tr>)}
    </tbody></table></div>
    <details><summary>Registros anteriores al inventario inicial</summary><p>Estos registros son históricos; no se descuentan del inventario inicial.</p>
      <h2>Pedidos entregados</h2>{history.error && <p role="alert">No se pudieron cargar los pedidos históricos.</p>}<ul>{history.data?.historicalOrders.map(o => <li key={o.id}>{o.id} · Entregado</li>)}</ul>
      <h2>Merma de este insumo</h2>{data.historicalWaste.length ? <ul>{data.historicalWaste.map(w => <li key={w.id}>{w.id} · {w.qty} {data.supply.unit}</li>)}</ul> : <p>Sin registros.</p>}</details></section>;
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

function Home() {
  const { messages:{ shell } } = useI18n();
  return <>
    <section className="welcome">
      <div className="welcome-copy">
        <p>{shell.workspace}</p>
        <h1>{shell.restaurant}</h1>
        <p>{shell.chooseStation}</p>
      </div>
      <div className="welcome-art" aria-hidden="true"><img src={brandMark} alt=""/></div>
    </section>
    <section className="station-picker" aria-labelledby="stations-heading">
      <h2 id="stations-heading">{shell.stations}</h2>
      <div className="station-links">
        {(Object.keys(shell.roles) as Role[]).map(role => <a className="station-link" href={`/${role}`} key={role}>
          <span className="station-link-title">{shell.roles[role]}</span>
          <span className="station-link-arrow" aria-hidden="true">→</span>
          <span className="station-link-description">{shell.stationActions[role]}</span>
        </a>)}
      </div>
    </section>
    <footer className="home-footer"><a href="/evidence">{shell.evidence}</a></footer>
  </>;
}

function App() {
  const { language, setLanguage, messages: { shell } } = useI18n();
  const [session,setSession] = useState<Role | null>();
  const [pin,setPin] = useState("");
  const [signInFailed,setSignInFailed] = useState(false);
  const [signingIn,setSigningIn] = useState(false);
  useEffect(() => {
    if (!activeRole) return;
    const request = new AbortController();
    api<{ role:Role }>("/session",undefined,request.signal)
      .then(s => setSession(s.role))
      .catch(() => { if (!request.signal.aborted) setSession(null); });
    return () => request.abort();
  },[]);
  return <><a className="skip-link" href="#main">{shell.skipToContent}</a><header className="top"><div className="top-inner">
    <a className="brand" href="/"><img src={wordmark} alt="locotOS" width="150" height="50"/></a>
    <nav aria-label={shell.stations}>{Object.entries(shell.roles).map(([route,label]) => <a key={route} href={"/"+route} aria-current={route === activeRole ? "page" : undefined}>{label}</a>)}</nav>
    <select aria-label={shell.language} value={language} onChange={event => setLanguage(event.target.value === "en" ? "en" : "es")}>
      <option value="es" lang="es">{shell.spanish}</option>
      <option value="en" lang="en">{shell.english}</option>
    </select>
  </div></header>
    <main id="main" tabIndex={-1}>{location.pathname === "/evidence" ? <Evidence/> : !activeRole ? <Home/>
      : session === undefined ? <p className="panel signin" role="status">{shell.checkingSession}</p>
      : session !== activeRole ? <section className="panel signin">
      <h1>{shell.roles[activeRole]}</h1><p className="muted">{shell.stationActions[activeRole]}</p>
      <form onSubmit={async e => {
        e.preventDefault();
        if (signingIn) return;
        setSigningIn(true);
        setSignInFailed(false);
        try { await api("/session",{ role:activeRole,pin },AbortSignal.timeout(10_000)); setSession(activeRole); setPin(""); }
        catch { setSignInFailed(true); }
        finally { setSigningIn(false); }
      }}><label>{shell.demonstrationPin}<input autoComplete="current-password" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required value={pin} disabled={signingIn} onChange={e => setPin(e.target.value)}/></label>
      <button className="primary-wide" disabled={signingIn}>{signingIn ? shell.signingIn : shell.signIn}</button></form>{signInFailed && <p role="alert">{shell.signInError}</p>}
      <a href="/">{shell.changeStation}</a></section>
      : activeRole === "cashier" ? <Cashier/> : activeRole === "manager" ? location.pathname.includes("/inventory/") ? <Ledger/> : <Manager/> : <Station station={activeRole}/>}</main></>;
}
createRoot(document.getElementById("root")!).render(<LanguageProvider><App/></LanguageProvider>);
