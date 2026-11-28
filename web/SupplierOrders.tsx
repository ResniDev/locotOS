import { useEffect, useState } from "react";
import type { DispatchResponse, PurchaseResult } from "../shared/contract.js";
import { suppliers } from "../shared/seed.js";
import { useI18n } from "./src/i18n/index.js";

type InventoryItem = { id:string; name:string; unit:string };
type Props = { proposalId:string; result:PurchaseResult; inventory:InventoryItem[] };

async function dispatchRequest(proposalId: string, signal?: AbortSignal, body?: { supplierId:string; sent:boolean }) {
  const response = await fetch(`/api/purchase-proposals/${encodeURIComponent(proposalId)}/supplier-dispatches`, body
    ? { method:"POST",headers:{ "Content-Type":"application/json" },body:JSON.stringify(body),signal }
    : { signal });
  if (!response.ok) throw new Error(`Dispatch request failed with status ${response.status}`);
  const result: DispatchResponse = await response.json();
  return result.sent.map(item => item.supplierId);
}

export function SupplierOrders({ proposalId, result, inventory }:Props) {
  const { messages, money, quantity, supplyName } = useI18n();
  const copy = messages.dispatch;
  const [online,setOnline] = useState(navigator.onLine);
  const [sent,setSent] = useState<string[]>();
  const [saving,setSaving] = useState(false);
  const [dispatchError,setDispatchError] = useState(false);
  const [feedback,setFeedback] = useState<"copied" | "manualCopy">();
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online",update); window.addEventListener("offline",update);
    return () => { window.removeEventListener("online",update); window.removeEventListener("offline",update); };
  },[]);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        let saved = await dispatchRequest(proposalId,controller.signal);
        const legacyKey = `supplier-orders:${proposalId}`;
        let legacy: Record<string,boolean> = {};
        try { legacy = JSON.parse(localStorage.getItem(legacyKey) ?? "{}") ?? {}; }
        catch { /* Browsers can disable local storage. */ }
        const suppliersInProposal = new Set(result.requirements.filter(line => line.toBuy > 0).map(line => line.supplierId));
        for (const [supplierId,marked] of Object.entries(legacy)) {
          if (marked === true && suppliersInProposal.has(supplierId) && !saved.includes(supplierId)) {
            saved = await dispatchRequest(proposalId,controller.signal,{ supplierId,sent:true });
          }
        }
        try { localStorage.removeItem(legacyKey); } catch { /* The server already saved the marks. */ }
        if (!controller.signal.aborted) { setSent(saved); setDispatchError(false); }
      } catch {
        if (!controller.signal.aborted) setDispatchError(true);
      }
    }
    void load();
    window.addEventListener("online",load);
    return () => { controller.abort(); window.removeEventListener("online",load); };
  },[proposalId,result]);
  const groups = new Map<string,PurchaseResult["requirements"]>();
  for (const line of result.requirements.filter(line => line.toBuy > 0)) {
    const lines = groups.get(line.supplierId) ?? [];
    lines.push(line); groups.set(line.supplierId,lines);
  }
  const copyMessage = async (message:string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(message);
      setFeedback("copied");
    } catch {
      // Clipboard API requires a secure context; selection also works on plain LAN HTTP.
      const field = document.createElement("textarea");
      field.value = message; field.style.position = "fixed"; field.style.opacity = "0";
      document.body.appendChild(field); field.focus(); field.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch { /* Keep the visible message available for manual selection. */ }
      field.remove();
      setFeedback(copied ? "copied" : "manualCopy");
    }
  };
  return <section aria-label={copy.heading}>
    <h3>{copy.heading}</h3>
    <p>{copy.instructions}</p>
    {feedback && <p role="status">{copy[feedback]}</p>}
    {dispatchError && <p role="alert">{copy.error}</p>}
    <div className="supplier-order-list">{[...groups].map(([supplierId,lines]) => {
      const supplier = suppliers.find(item => item.id === supplierId);
      const total = lines.reduce((sum,line) => sum + (line.lineCost ?? 0),0);
      const descriptions = lines.map(line => {
        const item = inventory.find(item => item.id === line.supplyId);
        const unit = item?.unit ?? "unid";
        const unitMultiplier = unit === "g" || unit === "ml" ? 1000 : 1;
        const orderingUnit = unit === "g" ? "kg" : unit === "ml" ? "L" : unit;
        const price = line.unitCost === null ? money(null) : `${money(line.unitCost * unitMultiplier,"exact")}/${orderingUnit}`;
        const name = supplyName(line.supplyId,item?.name ?? line.supplyId);
        return { line, name, qty:`${quantity(line.toBuy / unitMultiplier)} ${orderingUnit}`, price, subtotal:money(line.lineCost,"exact") };
      });
      const parts = descriptions.map(item => copy.line(item.qty,item.name,item.price,item.subtotal));
      const message = copy.draft(parts.join("; "),proposalId);
      return <article key={supplierId}>
        <h4>{supplierId} · {supplier?.name ?? supplierId}</h4>
        <ul>{descriptions.map(item => <li key={item.line.supplyId}>{item.qty} · {item.name} · {item.price} · {item.subtotal}</li>)}</ul>
        <p>{messages.purchase.total} · {money(lines.some(line => line.lineCost === null) ? null : total,"exact")} · {copy.reference} {proposalId}</p>
        <label>{copy.message}<textarea readOnly value={message} onFocus={event => event.currentTarget.select()}/></label>
        <button type="button" onClick={() => void copyMessage(message)}>{copy.copy}</button>{" "}
        {online ? <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">{copy.whatsApp}</a> : <span title={copy.internetRequired}><button type="button" disabled>{copy.whatsApp}</button></span>}
        <label className="check"><input type="checkbox" disabled={!sent || saving} checked={sent?.includes(supplierId) ?? false} onChange={async event => {
          if (!sent) return;
          const marked = event.currentTarget.checked;
          const before = sent;
          setSent(marked ? [...before,supplierId] : before.filter(id => id !== supplierId));
          setSaving(true);
          try {
            setSent(await dispatchRequest(proposalId,undefined,{ supplierId,sent:marked }));
            setDispatchError(false);
          } catch { setSent(before); setDispatchError(true); }
          finally { setSaving(false); }
        }}/>{copy.sent}</label>
      </article>;
    })}</div>
  </section>;
}
