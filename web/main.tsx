import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { isLocalQuoteUnit, localQuoteGrams, normalizeLocalQuote, normalizeQuote, type LocalQuoteUnit } from "../shared/money.js";
import type { Batch, MenuResponse, PricingResult, PurchaseResult, Role, SavedProposal, TicketStatus } from "../shared/contract.js";
import { packagingId, products, suppliers, supplies } from "../shared/seed.js";
import { SupplierOrders } from "./SupplierOrders.js";
import TableMonitor from "./TableMonitor.js";
import { TableReminders } from "./TableReminders.js";
import { LanJoin } from "./LanJoin.js";
import { HandoffNotice, SaleHandoff, SaleTiming, TicketAge, type TimedSale } from "./TicketTiming.js";
import { LanguageProvider, useI18n } from "./src/i18n/index.js";
import { cashierMessages } from "./src/i18n/cashier.js";
import "./style.css";

const roles = ["cashier", "kitchen", "bar", "manager"] as const;
const activeRole = roles.find(role => location.pathname.split("/")[1] === role);
const hosted = import.meta.env.VITE_LOCOTOS_HOSTED === "1";

class RequestError extends Error {
  constructor(message:string, public status:number, public code?:string, public details?:unknown) { super(message); }
}
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join("");

async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api" + path, body === undefined ? { signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(result.error?.message ?? `HTTP ${response.status}`,response.status,result.error?.code,result.error?.details);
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
    if (hosted) {
      const serviceQueue = path === "/menu" || path === "/sales" || path.startsWith("/tickets?");
      const interval = serviceQueue ? 1_500 : 10_000;
      let stopped = false;
      let next: ReturnType<typeof setTimeout>;
      const poll = async () => {
        await refresh();
        if (!stopped) next = setTimeout(poll, interval);
      };
      void poll();
      return () => { stopped = true; clearTimeout(next); };
    }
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
  },[refresh,path,eventType]);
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
type Order = Accepted & TimedSale & { mode:string; table:number|null; status:"open"|"ready"|"delivered" };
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
  const openOrders = orders.data?.filter(order => order.status !== "delivered");
  // Only kitchen dishes compete for the same supplies; drinks draw from their own stock.
  const alternatives = data?.products.filter(p => p.station === "kitchen" && p.availability[mode].portions > 0).map(p => {
    const { portions } = p.availability[mode];
    const [one,many] = copy.dishes.get(p.id) ?? [productName(p.id,p.name),productName(p.id,p.name)];
    return `${quantity(portions)} ${portions === 1 ? one : many}`;
  });
  return <section className="cashier-workspace"><div className="page-heading">
    <h1>{copy.heading}</h1><a className="cart-jump info-chip" href="#order-summary">{copy.cart} ↓</a>
    </div>{stale && <p className="notice" role="status">{copy.offline}</p>}{error && <p className="notice" role="alert">{copy.menuError}</p>}
    {!hosted && <TableReminders/>}
    <form className="cashier-layout" onSubmit={submit}>
      <div className="panel menu-panel">
      <fieldset disabled={busy || !!pending}><legend>{copy.service}</legend><div className="fields">
        <label>{copy.mode}<select value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="table">{copy.dineIn}</option><option value="takeaway">{takeaway}</option></select></label>
        {mode === "table" && <label>{copy.table}<input type="number" min="1" max="20" required value={table} onChange={e => setTable(e.target.valueAsNumber)}/></label>}
      </div>
      <div className="section-heading"><h2>{copy.menu}</h2>
        {data && <span className="info-chip">{messages.shell.menuItems(quantity(data.products.length))}</span>}
      </div>
      {data && <p className="muted menu-note">{copy.availability}</p>}
      {alternatives && alternatives.length > 0 && <p className="menu-note">{copy.alternatives(alternatives)}</p>}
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
          <div className="product"><div><div className="product-heading"><strong>{name}</strong><span className="product-price">{money(p.price)}</span></div>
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
      <div className="section-heading"><h2>{copy.cart}</h2>
        <span className="info-chip">{messages.shell.portionCount(quantity(lines.reduce((count,line) => count + line.qty,0)))}</span>
      </div>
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
    <div className="section-heading"><h2>{copy.accepted}</h2>
      {openOrders && <span className="info-chip">{messages.shell.orderCount(quantity(openOrders.length))}</span>}
    </div>
    {orders.error && <p role="alert">{copy.ordersError}</p>}
    {openOrders?.length === 0 && <p>{empty}</p>}
    <ul className="rows accepted-orders">{openOrders?.map(order => <li key={order.number}>
      <div><div className="order-meta"><strong>{messages.station.order(String(order.number))}</strong>
        <span className="info-chip">{order.table ? tableLabel(quantity(order.table)) : takeaway}</span>
        <span className={`ticket-status ${order.status}`}>{copy.status[order.status]}</span>
      </div>
        <small>{order.tickets.map(t => `${messages.shell.roles[t.station]}: ${messages.station.status[t.status]}`).join(" · ")}</small>
        <SaleHandoff sale={order}/>
      </div>
      {order.status === "ready" && <button disabled={busy} onClick={() => void api(`/sales/${order.number}/deliver`,{}).then(orders.refresh,() => setResult("deliveryError"))}>{copy.deliver}</button>}
    </li>)}</ul></section></section>;
}

type Ticket = {
  id:number; saleNumber:number; status:TicketStatus; mode:"table"|"takeaway"; table:number|null;
  pendingAt:string; readyAt:string|null; peerReadyAt?:string|null; lines:{ qty:number; name:string }[];
};
const nextStatus = { pending:"in_preparation", in_preparation:"ready" } as const;
function Station({ station }: { station:"kitchen"|"bar" }) {
  const { messages, productName, quantity } = useI18n();
  const copy = messages.station;
  const { data,error,stale,refresh } = useResource<Ticket[]>("/tickets?station=" + station);
  const [failure,setFailure] = useState<"changedTicket" | "forbidden" | "missingTicket" | "transitionError">();
  const [busy,setBusy] = useState<number>();
  const [undo,setUndo] = useState<{ id:number; from:TicketStatus; to:TicketStatus }>();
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
    const number = String(ticket.saleNumber);
    const action = status === "pending" ? copy.start : copy.markReady;
    return <article className="ticket" key={ticket.id}><header><h3>{copy.order(number)}</h3><span className={`ticket-status ${status}`}>{copy.status[status]}</span></header>
    <p>{ticket.mode === "table" && ticket.table !== null ? copy.table(quantity(ticket.table)) : copy.takeaway} · <TicketAge pendingAt={ticket.pendingAt} readyAt={ticket.readyAt}/></p>
    {status !== "ready" && ticket.peerReadyAt && <HandoffNotice readyAt={ticket.peerReadyAt} readyStation={station === "bar" ? "kitchen" : "bar"}/>}
    <ul>{ticket.lines.map((line,i) => {
      const id = products.find(product => product.name === line.name)?.id;
      return <li key={i}>{quantity(line.qty)} × {id ? productName(id,line.name) : line.name}</li>;
    })}</ul>
    {(status !== "ready" || undo?.id === ticket.id) && <div className="ticket-actions">
    {status !== "ready" && <button aria-label={copy.actionForOrder(action,number)} disabled={stale || busy !== undefined} onClick={() => void move(ticket.id,status,nextStatus[status],true)}>
      {action}</button>}
    {undo?.id === ticket.id && <button className="secondary" aria-label={copy.undoOrder(number)} disabled={stale || busy !== undefined} onClick={() => void move(ticket.id,undo.to,undo.from,false)}>{copy.undo}</button>}
    </div>}
  </article>;
  };
  const ready = data?.filter(ticket => ticket.status === "ready") ?? [];
  const active = data?.filter(ticket => ticket.status !== "ready") ?? [];
  return <section className="station-workspace"><div className="page-heading"><h1>{copy.heading[station]}</h1>
    {data && <div className="chip-group"><span className="info-chip">{copy.activeHeading} <b>{quantity(active.length)}</b></span>
    <span className="ticket-status ready">{copy.readyHeading} <b>{quantity(ready.length)}</b></span></div>}
    </div>
    {stale && <p role="status">{copy.offline}</p>}
    {(failure || error) && <p role="alert">{failure ? copy[failure] : copy.loadError}</p>}
    {data?.length === 0 && <p className="panel empty-state">{copy.empty}</p>}
    {active.length > 0 && <section className="ticket-lane"><h2>{copy.activeHeading}</h2><div className="tickets">{active.map(card)}</div></section>}
    {ready.length > 0 && <section className="ticket-lane"><h2>{copy.readyHeading}</h2><div className="tickets">{ready.map(card)}</div></section>}
  </section>;
}

type Supply = { id:string; name:string; unit:string; supplierId:string; unitCost:number|null; onHand:number; minimum:number };
type Summary = {
  live:{ orderCount:number; revenue:number; contribution:number };
  inventory:(Supply & { reconciled:boolean; batchCoverage:number|null })[]; suppliers:{ id:string; name:string }[];
  margins:{ id:string; name:string; price:number; previousCost:number; currentCost:number }[];
  historicalOrders:{ id:string; mode:string }[];
  sales:(TimedSale & { number:number; total:number; cost:number })[];
  productsSold:{ productId:string; qty:number }[];
  batchCost:number; previousBatchCost:number; packagingCost:number;
};
type Candidate = {
  supplierId:string|null; supplyId:string|null; supplierMatches:boolean; price:string|null; priceUnit:string|null;
  normalizedCost:number|null; changePct:number|null; sourceSpan:string; effectiveDate:string|null;
  conversion:{ grams:number;unit:LocalQuoteUnit } | null; requiresPriceConfirmation:boolean; affected:{name:string;price:number;beforeCost:number;afterCost:number}[];
};
type Quote = { id:string; supplyId:string; supplierId:string; price:string; unit:string; effectiveAt:string; source:"manual"|"assistant"; unitCost:number };

function Quotes({ summary, refresh, onModelCall }: { summary: Summary; refresh: () => Promise<void>; onModelCall:() => void }) {
  const { messages, locale, money, percent, productName, supplyName } = useI18n();
  const copy = messages.quotes;
  const [supplierId,setSupplier] = useState("PROV-01");
  const [supplyId,setSupply] = useState("INS-01");
  const [price,setPrice] = useState("");
  const [unit,setUnit] = useState("");
  const [effectiveAt,setDate] = useState(new Date().toLocaleDateString("sv-SE",{ timeZone:"America/La_Paz" }));
  const [status,setStatus] = useState<"fallbackEmpty" | "fallback" | "clarification" | "photoSize" | "saved" | "captureError" | "saveError" | "validation" | "forbidden">();
  const reportError = (error:unknown, fallback:"captureError" | "saveError") => setStatus(
    error instanceof RequestError && error.code === "VALIDATION" ? "validation"
    : error instanceof RequestError && error.code === "FORBIDDEN_ROLE" ? "forbidden" : fallback,
  );
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState("");
  const [photo,setPhoto] = useState<File>();
  const [candidates,setCandidates] = useState<Candidate[]>([]);
  const [capturedText,setCapturedText] = useState<string>();
  const [source,setSource] = useState<string>();
  const [confirm,setConfirm] = useState(false);
  const supply = summary.inventory.find(s => s.id === supplyId);
  const options = supply?.unit === "g" ? ["Bs/kg","Bs/g"] : supply?.unit === "ml" ? ["Bs/L","Bs/ml"] : ["Bs/unid"];
  if (supply?.unit === "g" && isLocalQuoteUnit(unit)) options.push(unit);
  const priceUnit = unit ? options.includes(unit) ? unit : "" : options[0];
  const conversionLabel = (grams:number, localUnit:LocalQuoteUnit) => {
    const useKilograms = localUnit === "Bs/arroba";
    const weight = new Intl.NumberFormat(locale).format(useKilograms ? grams / 1000 : grams);
    return copy.localUnit.replace("{weight}",`${weight} ${useKilograms ? "kg" : "g"}`).replace("{unit}",localUnit.split("/")[1]);
  };
  const history = useResource<Quote[]>("/quotes?supplyId=" + supplyId);
  let normalized: number | null = null;
  try { if (priceUnit) normalized = isLocalQuoteUnit(priceUnit) ? normalizeLocalQuote(price,priceUnit) : normalizeQuote(price,priceUnit === "Bs/kg" || priceUnit === "Bs/L" ? 1000 : 1); } catch { /* Draft may be incomplete. */ }
  return <section id="quotes"><h2>{copy.heading}</h2>
    <details><summary>{copy.capture}</summary>
      <form onSubmit={async e => {
        e.preventDefault(); setStatus(undefined); setBusy(true); setCandidates([]);
        try {
          const image = photo ? await new Promise<{mediaType:string;data:string}>((resolve,reject) => {
            const reader = new FileReader();
            reader.onerror = reject;
            reader.onload = () => resolve({mediaType:photo.type,data:String(reader.result).split(",")[1]});
            reader.readAsDataURL(photo);
          }) : undefined;
          const reply = await api<{kind:string;candidates:Candidate[];fields?:{supplierId?:string;supplyId?:string;price?:string;priceUnit?:string;effectiveDate?:string}}>("/quote-capture",image ? {image} : {text:note});
          setCandidates(reply.candidates); setCapturedText(image ? undefined : note); onModelCall();
          if (reply.kind === "fallback") {
            const fields = reply.fields;
            const resolvedSupply = summary.inventory.find(item => item.id === fields?.supplyId);
            const compatibleSupply = resolvedSupply && (!fields?.supplierId || resolvedSupply.supplierId === fields.supplierId);
            const hasPrefill = fields?.supplierId || compatibleSupply || fields?.price || fields?.effectiveDate;
            if (hasPrefill) {
              setSupplier(fields?.supplierId ?? "");
              setSupply(compatibleSupply ? resolvedSupply.id : "");
              setPrice(fields?.price ?? "");
              setUnit(fields?.priceUnit ?? "");
              if (fields?.effectiveDate) setDate(fields.effectiveDate);
              setSource(undefined);
              setConfirm(false);
            }
            setStatus(hasPrefill ? "fallback" : "fallbackEmpty");
            document.querySelector<HTMLInputElement>("#quote-price")?.focus();
          }
          if (reply.kind === "clarification") setStatus("clarification");
        } catch (error) { reportError(error,"captureError"); } finally { setBusy(false); }
      }}>
        <label>{copy.message}<textarea maxLength={10000} value={note} onChange={e=>setNote(e.target.value)}/></label>
        <label>{copy.photo}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{
          const selected=e.target.files?.[0];
          if (selected && selected.size > 3_000_000) { e.target.value=""; setPhoto(undefined); setStatus("photoSize"); }
          else setPhoto(selected);
        }}/></label>
        <button disabled={busy || !photo && !note.trim()}>{copy.extract}</button>
      </form>
      {candidates.map((candidate,i)=><article key={i}>
        <h3>{candidate.supplyId ? supplyName(candidate.supplyId,supplyById(candidate.supplyId)?.name ?? candidate.supplyId) : copy.confirmSupply} · {candidate.price !== null && candidate.priceUnit ? `${money(Number(candidate.price) * 1_000_000,"exact")}/${candidate.priceUnit.split("/")[1]}` : copy.confirmPrice}</h3>
        <blockquote>{candidate.sourceSpan}</blockquote>
        <p>{candidate.supplierMatches ? candidate.supplierId : copy.confirmSupplier}</p>
        {candidate.changePct !== null && <p>{money(candidate.normalizedCost,"exact")}/{copy.baseUnit} · {percent(candidate.changePct / 100)}</p>}
        {candidate.conversion && <p>{conversionLabel(candidate.conversion.grams,candidate.conversion.unit)}</p>}
        <ul>{candidate.affected.map(item=><li key={item.name}>{productName(products.find(p => p.name === item.name)?.id ?? "",item.name)} · {percent((item.price-item.beforeCost) / item.price)} → {percent((item.price-item.afterCost) / item.price)}</li>)}</ul>
        <button type="button" onClick={()=>{
          if (candidate.supplierMatches && candidate.supplierId && candidate.supplyId) { setSupplier(candidate.supplierId); setSupply(candidate.supplyId); }
          const quotedUnit = candidate.priceUnit;
          if (candidate.supplierMatches && candidate.normalizedCost !== null && quotedUnit) {
            if (quotedUnit === "Bs/docena") { setUnit("Bs/unid"); setPrice(String(candidate.normalizedCost/1000000)); }
            else { setUnit(quotedUnit); setPrice(candidate.price ?? ""); }
          } else { setUnit(""); setPrice(""); }
          if (candidate.effectiveDate) setDate(candidate.effectiveDate);
          setSource(capturedText ?? candidate.sourceSpan); setConfirm(candidate.requiresPriceConfirmation || !candidate.supplierMatches);
          document.querySelector<HTMLInputElement>("#quote-price")?.focus();
        }}>{copy.review}</button>
      </article>)}
    </details>
    <form onSubmit={async e => {
      e.preventDefault(); setStatus(undefined); setBusy(true);
      try {
        const localUnit = isLocalQuoteUnit(priceUnit);
        if (localUnit && !window.confirm(conversionLabel(localQuoteGrams[priceUnit],priceUnit))) return;
        if (confirm && !window.confirm(copy.confirmation)) return;
        await api("/quotes",{ supplierId,supplyId,price,unit:priceUnit,effectiveAt,source:source ? "assistant" : "manual",rawText:source,
          conversionConfirmed:localUnit ? true : undefined });
        setStatus("saved"); setSource(undefined); setConfirm(false); await refresh(); await history.refresh();
      }
      catch(err) { reportError(err,"saveError"); } finally { setBusy(false); }
    }}><div className="fields">
      <label>{messages.purchase.supplier}<select value={supplierId} onChange={e => {
        const nextSupplier = e.target.value;
        setSupplier(nextSupplier);
        if (supply?.supplierId !== nextSupplier) {
          setSupply(summary.inventory.find(s => s.supplierId === nextSupplier)?.id ?? "");
          if (supply) setUnit("");
          if (isLocalQuoteUnit(unit)) setPrice("");
        }
      }}><option value="" disabled>{copy.confirmSupplier}</option>{summary.suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>{messages.purchase.item}<select value={supplyId} onChange={e => { setSupply(e.target.value);
        if (supply) setUnit("");
        if (isLocalQuoteUnit(unit)) setPrice(""); }}>
        <option value="" disabled>{copy.confirmSupply}</option>
        {summary.inventory.filter(s => !supplierId || s.supplierId === supplierId).map(s => <option key={s.id} value={s.id}>{supplyName(s.id,s.name)}</option>)}</select></label>
      <label>{copy.price}<input id="quote-price" required type="number" min="0.000001" step="0.000001" value={price} onChange={e => setPrice(e.target.value)}/></label>
      <label>{copy.unit}<select value={priceUnit} onChange={e => { if (isLocalQuoteUnit(unit)) setPrice(""); setUnit(e.target.value); }}>{!priceUnit && <option value="" disabled>{copy.confirmUnit}</option>}{options.map(u => <option key={u}>{u}</option>)}</select></label>
      <label>{copy.effective}<input required type="date" value={effectiveAt} onChange={e => setDate(e.target.value)}/></label>
    </div>
    {normalized !== null && <p>{money(normalized,"exact")}/{supply?.unit}
      {supply?.unitCost ? ` · ${percent(normalized / supply.unitCost - 1)} · ${money(normalized - supply.unitCost,"exact")}/${supply.unit}` : ""}</p>}
    {normalized !== null && supply?.unitCost != null && <ul>{products.flatMap(product => {
      const ingredient = product.recipe.find(line => line.supplyId === supply.id);
      const current = summary.margins.find(item=>item.id===product.id);
      if (!ingredient || !current) return [];
      const projected = current.currentCost + ingredient.qty * (normalized - supply.unitCost!);
      const margin = (cost:number) => percent((current.price-cost) / current.price);
      return <li key={product.id}>{productName(product.id,product.name)} · {margin(current.currentCost)} → {margin(projected)}</li>;
    })}</ul>}
    {isLocalQuoteUnit(priceUnit) && <p>{conversionLabel(localQuoteGrams[priceUnit],priceUnit)}</p>}
    <button disabled={busy || normalized === null || !supplierId || !supplyId}>{copy.save}</button></form>
    {status && <p role="status">{copy[status]}</p>}
    <details><summary>{copy.history}</summary>{history.error && <p role="alert">{copy.historyError}</p>}
      <ul>{history.data?.map(q => <li key={q.id}>{new Date(q.effectiveAt).toLocaleDateString(locale,{ timeZone:"UTC" })} · {q.supplierId} · {money(Number(q.price) * 1_000_000,"exact")}/{q.unit.split("/")[1]} · {money(q.unitCost,"exact")}/{supply?.unit} · {copy.source[q.source]}</li>)}</ul></details>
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
  kind:string; conversationId:string; message:string; language:"es"|"en"; provider?:string;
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
    {reply?.message && <p role="status" lang={reply.kind === "fallback" ? i18n.language : reply.language}>
      {reply.kind === "fallback" ? copy.assistantUnavailable : reply.message}</p>}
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
function PricingTable({ result }: { result:PricingResult }) {
  const { messages:{ pricing:copy }, money, percent, productName } = useI18n();
  return <><div className="scroll"><table><thead><tr><th>{copy.dish}</th><th>{copy.currentPrice}</th><th>{copy.currentCost}</th><th>{copy.suggestedPrice}</th><th>{copy.rounded}</th><th>{copy.contribution}</th><th>{copy.margin}</th></tr></thead>
    <tbody>{result.rows.map(row => <tr key={row.productId}><th>{productName(row.productId,products.find(p => p.id === row.productId)?.name ?? row.productId)}</th><td>{money(row.currentPrice)}</td><td>{money(row.cost,"exact")}</td>
      <td>{money(row.price,"exact")}</td><td>{money(row.roundedPrice)}</td><td>{money(row.contribution,"exact")}</td><td>{percent(row.marginTenthsPct / 1000)}</td></tr>)}</tbody></table></div>
    <p>{copy.recovery(money(result.recovery),money(result.batchLoss))}</p></>;
}

function PricingPanel() {
  const { messages:{ pricing:copy } } = useI18n();
  const [target,setTarget] = useState<PricingResult["target"]>("keepContributionBs");
  const [maxIncrease,setMaxIncrease] = useState("1");
  const [result,setResult] = useState<PricingResult>();
  const [error,setError] = useState<"error" | "validation" | "forbidden">();
  return <details><summary>{copy.heading}</summary>
    <form onSubmit={async e => {
      e.preventDefault(); setError(undefined);
      try {
        setResult(await api<PricingResult>("/pricing/scenarios",{ productIds:["PROD-01","PROD-02","PROD-03"],target,
          maxIncreaseBs:target === "maxIncreaseBs" ? maxIncrease : undefined }));
      } catch (err) {
        setError(err instanceof RequestError && err.code === "VALIDATION" ? "validation"
          : err instanceof RequestError && err.code === "FORBIDDEN_ROLE" ? "forbidden" : "error");
      }
    }}><div className="fields">
      <label>{copy.targetLabel}<select value={target} onChange={e => setTarget(e.target.value as PricingResult["target"])}>
        {Object.entries(copy.target).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {target === "maxIncreaseBs" && <label>{copy.maxIncrease}<input type="number" min="0" step="0.01" required value={maxIncrease} onChange={e => setMaxIncrease(e.target.value)}/></label>}
    </div><button>{copy.calculate}</button></form>
    {error && <p role="alert">{copy[error]}</p>}
    {result && <PricingTable result={result}/>}
  </details>;
}

type Connectivity = { providers:string[]; cloud:"reachable"|"unreachable"|"unknown"; local:"reachable"|"unreachable"|"unknown" };
function ConnectionLabel({ status }: { status?:Connectivity }) {
  const { messages:{ manager:copy } } = useI18n();
  if (!status) return null;
  const text = !status.providers.length ? copy.assistantOff
    : status.cloud === "unreachable" ? (status.local === "reachable" ? copy.localModel : copy.localOnly)
    : status.cloud === "reachable" ? copy.online : copy.unknownInternet;
  return <p className="connection info-chip" role="status">{text}</p>;
}

function Manager() {
  const { messages, money, quantity, percent, productName, supplyName } = useI18n();
  const { manager:copy, shell } = messages;
  const { data,error,stale,refresh } = useResource<Summary>("/manager/summary");
  const connectivity = useResource<Connectivity>("/connectivity");
  if (!data) return error ? <p role="alert">{copy.loadError}</p> : <p role="status">{copy.loading}</p>;
  const purchase = <Purchase inventory={data.inventory} sales={data.sales} onModelCall={() => void connectivity.refresh()}/>;
  if (location.pathname === "/manager/purchase") return <div className="manager-workspace">
    <div className="page-heading"><h1>{shell.purchases}</h1><a className="button-link" href="/manager">{shell.backToManager}</a></div><ConnectionLabel status={connectivity.data}/>
    {stale && <p role="status">{copy.offline}</p>}
    {purchase}
  </div>;
  const margin = (price:number,cost:number) => percent((price-cost) / price);
  return <div className="manager-workspace manager-index"><div className="manager-overview">
    <div className="page-heading"><div><h1>{shell.roles.manager}</h1><ConnectionLabel status={connectivity.data}/></div><a className="button-link" href="/manager/purchase">{shell.openPurchases} <span aria-hidden="true">→</span></a></div>
    <dl className="sales">
      <div><dt>{copy.revenue}</dt><dd>{money(data.live.revenue)}</dd></div><div><dt>{copy.orders}</dt><dd>{quantity(data.live.orderCount)}</dd></div>
      <div><dt>{copy.recordedContribution}</dt><dd>{money(data.live.contribution)}</dd></div>
    </dl></div>
    <nav className="jump">{!hosted && <a href="/manager/tables">{shell.tables}</a>}<a href="#sales">{copy.sales}</a><a href="#inventory">{copy.inventory}</a><a href="#quotes">{messages.quotes.heading}</a><a href="#margins">{copy.margins}</a><a href="#purchases">{shell.purchases}</a>{!hosted && <a href="#lan-joins">{messages.lan.heading}</a>}</nav>
    {stale && <p role="status">{copy.offline}</p>}
    <section id="sales"><h2>{copy.serviceSales}</h2><ul className="rows manager-orders">{data.sales.map(s => <li key={s.number} id={`sale-${s.number}`}>
      {messages.station.order(String(s.number))} · {money(s.total)}
      <SaleTiming sale={s}/>
    </li>)}</ul>
    {data.productsSold.length > 0 && <ul className="chip-group sold-items" aria-label={copy.sold}>{data.productsSold.map(p => <li className="info-chip" key={p.productId}>{quantity(p.qty)} × {productName(p.productId,data.margins.find(m => m.id === p.productId)?.name ?? p.productId)}</li>)}</ul>}
    <details><summary>{copy.history}</summary><p>{copy.historyNote}</p><ul>{data.historicalOrders.map(o => <li key={o.id}>{o.id} · {copy.delivered}</li>)}</ul></details></section>
    <section id="inventory"><h2>{copy.inventory}</h2><div className="scroll"><table>
      <thead><tr><th>{messages.purchase.item}</th><th>{copy.available}</th><th>{copy.minimum}</th><th>{copy.status}</th><th>{copy.coverage}</th><th>{copy.reconciliation}</th></tr></thead>
      <tbody>{data.inventory.map(s => <tr key={s.id}><th><a href={`/manager/inventory/${s.id}`}>{supplyName(s.id,s.name)}</a></th><td>{quantity(s.onHand)} {s.unit}</td>
      <td>{quantity(s.minimum)} {s.unit}</td><td><span className={s.onHand < s.minimum ? "stock-pill stock-low" : "stock-pill"}>{s.onHand < s.minimum ? copy.below : copy.available}</span></td><td>{s.batchCoverage === null ? "—" : copy.coverageLeft(quantity(s.batchCoverage))}</td><td><a href={`/manager/inventory/${s.id}`}>{s.reconciled ? copy.reconciled : copy.reviewBalance}</a></td></tr>)}</tbody></table></div></section>
    <Quotes summary={data} refresh={refresh} onModelCall={() => void connectivity.refresh()}/>
    <section id="margins"><h2>{copy.productMargins}</h2><div className="scroll"><table><thead><tr><th>{messages.purchase.product}</th><th>{messages.quotes.price}</th><th>{copy.costChange}</th><th>{copy.contributionChange}</th><th>{copy.marginChange}</th></tr></thead>
      <tbody>{data.margins.map(m => <tr key={m.id}><th>{productName(m.id,m.name)}</th><td>{money(m.price)}</td><td>{money(m.previousCost,"exact")} → {money(m.currentCost,"exact")}</td><td>{money(m.price-m.previousCost,"exact")} → {money(m.price-m.currentCost,"exact")}</td>
      <td>{margin(m.price,m.previousCost)} → {margin(m.price,m.currentCost)}</td></tr>)}</tbody></table></div>
      <p>{copy.previousBatch} {money(data.live.revenue-data.previousBatchCost)} · {copy.currentBatch} {money(data.live.revenue-data.batchCost)} · {copy.batchChange} {money(data.previousBatchCost-data.batchCost)} · {copy.packaging} {money(data.packagingCost)}</p>
      <PricingPanel/></section>
    {purchase}
    {!hosted && <LanJoin roles={shell.roles}/>}</div>;
}

type MovementKind = keyof ReturnType<typeof useI18n>["messages"]["ledger"]["movement"];
function Ledger() {
  const { messages, locale, productName, quantity, supplyName } = useI18n();
  const copy = messages.ledger;
  const id = location.pathname.split("/").at(-1);
  const { data,error } = useResource<{ supply:Supply; opening:number; onHand:number; reconciled:boolean; movements:{ id:number; refId:string; delta:number; balanceAfter:number; kind:MovementKind; actorRole:Role; at:string; breakdown:{name:string; productId:string; portions:number; qtyPerPortion:number}[] }[]; historicalWaste:{id:string; qty:number}[] }>("/inventory/" + id + "/ledger");
  const history = useResource<Summary>("/manager/summary");
  const [kind,setKind] = useState("");
  if (!data) return error ? <p role="alert">{copy.loadError}</p> : <p role="status">{copy.loading}</p>;
  const movementTotal = data.movements.reduce((sum,m) => sum + m.delta,0);
  const amount = (value:number) => `${quantity(value)} ${data.supply.unit}`;
  return <section className="panel ledger"><a href="/manager#inventory">{copy.back}</a><h1>{supplyName(data.supply.id,data.supply.name)}</h1>
    <p>{messages.manager.available} {amount(data.onHand)} · {data.reconciled ? messages.manager.reconciled : messages.manager.reviewBalance}</p>
    <p>{copy.equation} · {amount(data.opening)} {movementTotal < 0 ? "−" : "+"} {amount(Math.abs(movementTotal))} = {amount(data.onHand)}</p>
    <label>{copy.movements}<select value={kind} onChange={e => setKind(e.target.value)}><option value="">{copy.all}</option>
      {Object.entries(copy.filters).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <div className="scroll"><table><thead><tr><th>{copy.movementHeading}</th><th>{messages.purchase.qty}</th><th>{copy.balance}</th><th>{copy.roleDate}</th></tr></thead><tbody>
      <tr><th>{copy.opening}</th><td>—</td><td>{amount(data.opening)}</td><td>—</td></tr>
      {data.movements.filter(m => !kind || kind === m.kind).map(m => <tr key={m.id}>
        <th>{m.kind === "sale" ? <a href={`/manager#sale-${m.refId}`}>{messages.station.order(m.refId)}</a> : `${copy.movement[m.kind]} · ${m.refId}`}
          {m.breakdown.map((line,i) => <small key={i}>{quantity(line.portions)} × {productName(line.productId,line.name)} · {amount(line.qtyPerPortion)}/{copy.portion}</small>)}</th>
        <td>{m.delta>0 ? "+" : ""}{amount(m.delta)}</td><td>{amount(m.balanceAfter)}</td><td>{messages.shell.roles[m.actorRole]} · {new Date(m.at).toLocaleString(locale,{ timeZone:"America/La_Paz" })}</td>
      </tr>)}
    </tbody></table></div>
    <details><summary>{copy.history}</summary><p>{messages.manager.historyNote}</p>
      <h2>{copy.deliveredOrders}</h2>{history.error && <p role="alert">{copy.historyError}</p>}<ul>{history.data?.historicalOrders.map(o => <li key={o.id}>{o.id} · {messages.manager.delivered}</li>)}</ul>
      <h2>{copy.supplyWaste}</h2>{data.historicalWaste.length ? <ul>{data.historicalWaste.map(w => <li key={w.id}>{w.id} · {amount(w.qty)}</li>)}</ul> : <p>{copy.empty}</p>}</details></section>;
}

function Evidence() {
  type Result = {date:string;provider:string;model:string;metrics:{correct:number;total:number;parityPass:number;parityTotal:number;p50ms:number;p95ms:number;schemaFailures:number;groundingFailures:number;estimatedUsd:number|null}};
  const { messages:{ evidence:copy }, locale, quantity, usd } = useI18n();
  const [result,setResult] = useState<Result|null|undefined>();
  const [error,setError] = useState(false);
  useEffect(() => {
    fetch("/evidence/results").then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }).then(setResult).catch(() => setError(true));
  },[]);
  return <section className="evidence-workspace"><h1>{copy.heading}</h1>{error && <p role="alert">{copy.loadError}</p>}
    {result === null && <p>{copy.empty}</p>}
    {result && <><p>{result.model} · {result.provider} · {new Date(result.date).toLocaleDateString(locale,{ timeZone:"UTC" })}</p><table><tbody>
      <tr><th>{copy.correct}</th><td>{quantity(result.metrics.correct)}/{quantity(result.metrics.total)}</td></tr>
      <tr><th>{copy.parity}</th><td>{quantity(result.metrics.parityPass)}/{quantity(result.metrics.parityTotal)}</td></tr>
      <tr><th>{copy.failures}</th><td>{quantity(result.metrics.schemaFailures)} / {quantity(result.metrics.groundingFailures)}</td></tr>
      <tr><th>{copy.latency}</th><td>{quantity(result.metrics.p50ms)} / {quantity(result.metrics.p95ms)} ms</td></tr>
      <tr><th>{copy.cost}</th><td>{result.metrics.estimatedUsd === null ? copy.localModel : usd(result.metrics.estimatedUsd)}</td></tr>
    </tbody></table></>}
  </section>;
}

function Home() {
  const { messages:{ shell } } = useI18n();
  return <div className="home">
    <section className="welcome">
      <div className="welcome-copy">
        <span className="wordmark textile-wordmark" aria-hidden="true"/>
        <h1>{shell.restaurant}</h1>
        <p>{shell.chooseStation}</p>
      </div>
    </section>
    <section className="station-picker" aria-labelledby="stations-heading">
      <h2 id="stations-heading">{shell.stations}</h2>
      <div className="station-links">
        {(Object.keys(shell.roles) as Role[]).map(role => <a className="station-link" href={`/${role}`} key={role}>
          <span className="station-link-title">{shell.roles[role]}</span>
          <span className="station-link-arrow" aria-hidden="true">↗</span>
          <span className="station-link-description">{shell.stationActions[role]}</span>
        </a>)}
      </div>
    </section>
    <footer className="home-footer"><a href="/evidence">{shell.evidence}</a></footer>
  </div>;
}

function App() {
  const { language, setLanguage, messages: { shell } } = useI18n();
  const [session,setSession] = useState<Role | null>();
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    if (!activeRole) return;
    const request = new AbortController();
    const timeout = AbortSignal.timeout(10_000);
    api<{ role:Role }>("/session",{ role:activeRole },AbortSignal.any([request.signal,timeout]))
      .then(s => setSession(s.role))
      .catch(() => { if (!request.signal.aborted) setSession(null); });
    return () => request.abort();
  },[attempt]);
  return <><a className="skip-link" href="#main">{shell.skipToContent}</a><header className="top"><div className="top-inner">
    <a className="brand" href="/"><span className="pepper" aria-hidden="true"/><span className="wordmark"><span className="sr-only">LocotOS</span></span></a>
    <nav aria-label={shell.stations}>{Object.entries(shell.roles).map(([route,label]) => <a key={route} href={"/"+route} aria-current={route === activeRole ? "page" : undefined}>{label}</a>)}</nav>
    <select aria-label={shell.language} value={language} onChange={event => setLanguage(event.target.value === "en" ? "en" : "es")}>
      <option value="es" lang="es">{shell.spanish}</option>
      <option value="en" lang="en">{shell.english}</option>
    </select>
  </div></header>
    <main id="main" className={activeRole ? "station-main" : undefined} tabIndex={-1}>{location.pathname === "/evidence" ? <Evidence/> : !activeRole ? <Home/>
      : session === undefined ? <p className="panel signin" role="status">{shell.checkingSession}</p>
      : session !== activeRole ? <section className="panel signin">
      <p role="alert">{shell.signInError}</p>
      <button onClick={() => { setSession(undefined); setAttempt(n => n + 1); }}>{shell.retryStation}</button>
      <a href="/">{shell.changeStation}</a></section>
      : activeRole === "manager" && !hosted && location.pathname === "/manager/tables" ? <div className="manager-workspace"><a href="/manager">{shell.backToManager}</a><TableMonitor/></div>
      : activeRole === "cashier" ? <Cashier/> : activeRole === "manager" ? location.pathname.includes("/inventory/") ? <Ledger/> : <Manager/> : <Station station={activeRole}/>}</main></>;
}
createRoot(document.getElementById("root")!).render(<LanguageProvider><App/></LanguageProvider>);
