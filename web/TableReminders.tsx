import { useEffect, useRef, useState } from "react";
import { useI18n } from "./src/i18n/index.js";

type Table = { id: string; stateSince: string; reminderDue: boolean };
type Snapshot = { tables: Table[] };

export function TableReminders() {
  const { language } = useI18n();
  const [tables, setTables] = useState<Table[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const current = revision.current;
      try {
        const response = await fetch("/api/table-monitor?source=live", {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
        });
        if (!response.ok) throw new Error();
        const snapshot: Snapshot = await response.json();
        if (!controller.signal.aborted && revision.current === current)
          setTables(snapshot.tables.filter((table) => table.reminderDue));
      } catch {
        if (!controller.signal.aborted && revision.current === current) setTables([]);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 4000);
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  async function confirm(table: Table) {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/table-monitor/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ source: "live", id: table.id, stateSince: table.stateSince }),
      });
      if (!response.ok) throw new Error();
      const snapshot: Snapshot = await response.json();
      revision.current++;
      setTables(snapshot.tables.filter((item) => item.reminderDue));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  if (!tables.length && !failed) return null;
  return (
    <aside className="notice" aria-live="polite">
      {tables.length > 0 && (
        <>
          <strong>{language === "en" ? "Check on these tables" : "Revisar estas mesas"}</strong>
          <ul>
            {tables.map((table) => (
              <li key={table.id}>
                {table.id}{" "}
                <button type="button" disabled={busy} onClick={() => void confirm(table)}>
                  {language === "en" ? "Mark as attended" : "Marcar como atendida"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {failed && (
        <p role="alert">
          {language === "en"
            ? "Could not confirm the visit. Check the current table status."
            : "No se pudo confirmar la visita. Revisa el estado actual de la mesa."}
        </p>
      )}
    </aside>
  );
}
