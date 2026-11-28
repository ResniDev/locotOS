import { useEffect, useState } from "react";
import type { Role } from "../shared/contract.js";
import { useI18n } from "./src/i18n/index.js";

type Join = { role: Role; url: string; qr: string };

export function LanJoin({ roles }: { roles: Record<Role, string> }) {
  const { messages:{ lan:copy } } = useI18n();
  const [joins, setJoins] = useState<Join[]>();
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/manager/lan-joins", { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setJoins(await response.json());
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  const status = error ? copy.loadError : !joins ? copy.loading : joins.length === 0 ? copy.empty : null;

  return <section id="lan-joins" aria-labelledby="lan-joins-title">
    <h2 id="lan-joins-title">{copy.heading}</h2>
    {status ? <p role="status">{status}</p> : <>
      <p>{copy.instructions}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem" }}>
        {joins?.map(({ role, url, qr }) => <figure key={role} style={{ margin: 0 }}>
          <figcaption><strong>{roles[role]}</strong></figcaption>
          <img src={qr} alt={copy.qr(roles[role])} width={192} height={192}/>
          <small><a href={url}>{url}</a></small>
        </figure>)}
      </div>
    </>}
  </section>;
}
