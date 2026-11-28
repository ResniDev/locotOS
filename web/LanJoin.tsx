import { useEffect, useState } from "react";
import type { Role } from "../shared/contract.js";

type Join = { role: Role; url: string; qr: string };

export function LanJoin({ roles }: { roles: Record<Role, string> }) {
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

  const status = error ? "No se pudieron cargar los códigos QR." : !joins ? "Cargando códigos QR…" :
    joins.length === 0 ? "Conecta el servidor a la red local y reinicia locotOS." : null;

  return <section id="lan-joins" aria-labelledby="lan-joins-title">
    <h2 id="lan-joins-title">Conectar dispositivos</h2>
    {status ? <p role="status">{status}</p> : <>
      <p>Conecta el dispositivo a la misma red que el servidor y escanea el código de tu puesto.</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem" }}>
        {joins?.map(({ role, url, qr }) => <figure key={role} style={{ margin: 0 }}>
          <figcaption><strong>{roles[role]}</strong></figcaption>
          <img src={qr} alt={`Código QR para ${roles[role]}`} width={192} height={192}/>
          <small><a href={url}>{url}</a></small>
        </figure>)}
      </div>
    </>}
  </section>;
}
