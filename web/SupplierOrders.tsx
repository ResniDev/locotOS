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

// Preserve micro-bolivianos when a subtotal is not an exact number of cents.
const money = (value:number, language:"es"|"en") => {
  const whole = Math.trunc(value / 1_000_000);
  const fraction = String(value % 1_000_000).padStart(6,"0").replace(/0+$/,"").padEnd(2,"0");
  return `${whole}${language === "es" ? "," : "."}${fraction} Bs`;
};
const quantity = (value:number, unit:string, language:"es"|"en") => {
  const scaled = unit === "g" || unit === "ml";
  const number = scaled ? value / 1000 : value;
  return `${new Intl.NumberFormat(language === "es" ? "es-BO" : "en-US", { maximumFractionDigits:3 }).format(number)} ${unit === "g" ? "kg" : unit === "ml" ? "L" : unit}`;
};

export function SupplierOrders({ proposalId, result, inventory }:Props) {
  const { language } = useI18n();
  const [online,setOnline] = useState(navigator.onLine);
  const [sent,setSent] = useState<string[]>();
  const [saving,setSaving] = useState(false);
  const [dispatchError,setDispatchError] = useState(false);
  const [feedback,setFeedback] = useState("");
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
  const es = language === "es";
  const groups = new Map<string,PurchaseResult["requirements"]>();
  for (const line of result.requirements.filter(line => line.toBuy > 0)) {
    const lines = groups.get(line.supplierId) ?? [];
    lines.push(line); groups.set(line.supplierId,lines);
  }
  const copy = async (message:string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(message);
      setFeedback(es ? "Mensaje copiado." : "Message copied.");
    } catch {
      // Clipboard API requires a secure context; selection also works on plain LAN HTTP.
      const field = document.createElement("textarea");
      field.value = message; field.style.position = "fixed"; field.style.opacity = "0";
      document.body.appendChild(field); field.focus(); field.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch { /* Keep the visible message available for manual selection. */ }
      field.remove();
      setFeedback(copied ? (es ? "Mensaje copiado." : "Message copied.") : (es ? "Selecciona y copia el mensaje mostrado." : "Select and copy the message shown."));
    }
  };
  return <section aria-label={es ? "Pedidos a proveedores" : "Supplier orders"}>
    <h3>{es ? "Pedidos a proveedores" : "Supplier orders"}</h3>
    <p>{es ? "Abre WhatsApp y elige el contacto. Marca cada pedido cuando lo hayas enviado." : "Open WhatsApp and choose the contact. Mark each order when you have sent it."}</p>
    {feedback && <p role="status">{feedback}</p>}
    {dispatchError && <p role="alert">{es ? "No se pudo sincronizar el estado de envío." : "Could not sync supplier dispatch status."}</p>}
    <div className="supplier-order-list">{[...groups].map(([supplierId,lines]) => {
      const supplier = suppliers.find(item => item.id === supplierId);
      const total = lines.reduce((sum,line) => sum + (line.lineCost ?? 0),0);
      const descriptions = lines.map(line => {
        const item = inventory.find(item => item.id === line.supplyId);
        const unit = item?.unit ?? "unid";
        const unitMultiplier = unit === "g" || unit === "ml" ? 1000 : 1;
        const price = line.unitCost === null ? (es ? "sin cotización" : "no quote") : `${money(line.unitCost * unitMultiplier,language)}/${unit === "g" ? "kg" : unit === "ml" ? "L" : unit}`;
        const name = item?.name ?? line.supplyId;
        return { line, name, qty:quantity(line.toBuy,unit,language), price, subtotal:line.lineCost === null ? (es ? "sin cotización" : "no quote") : money(line.lineCost,language) };
      });
      const parts = descriptions.map(item => es ? `${item.qty} de ${item.name} a ${item.price} (total ${item.subtotal})` : `${item.qty} of ${item.name} at ${item.price} (total ${item.subtotal})`);
      const message = es ? `Buenas, soy de Silpanchería El Valle. Quisiera pedir ${parts.join("; ")}. Ref. ${proposalId}. Gracias.` : `Hello, I am from Silpanchería El Valle. I would like to order ${parts.join("; ")}. Ref. ${proposalId}. Thank you.`;
      return <article key={supplierId}>
        <h4>{supplierId} · {supplier?.name ?? supplierId}</h4>
        <ul>{descriptions.map(item => <li key={item.line.supplyId}>{item.qty} · {item.name} · {item.price} · {item.subtotal}</li>)}</ul>
        <p>Total: {lines.some(line => line.lineCost === null) ? (es ? "Sin cotización" : "No quote") : money(total,language)} · Ref. {proposalId}</p>
        <label>{es ? "Mensaje" : "Message"}<textarea readOnly value={message} onFocus={event => event.currentTarget.select()}/></label>
        <button type="button" onClick={() => void copy(message)}>{es ? "Copiar mensaje" : "Copy message"}</button>{" "}
        {online ? <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">{es ? "Abrir en WhatsApp" : "Open in WhatsApp"}</a> : <span title={es ? "Necesitas conexión a internet" : "Internet connection required"}><button type="button" disabled>{es ? "Abrir en WhatsApp" : "Open in WhatsApp"}</button></span>}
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
        }}/>{es ? "Pedido enviado" : "Order sent"}</label>
      </article>;
    })}</div>
  </section>;
}
