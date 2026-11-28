import { useEffect, useRef, useState } from "react";
import { prepareTableDetector, type Zone } from "../shared/table-vision.js";
import { useI18n } from "./src/i18n/index.js";
import { tableMonitorMessages } from "./src/i18n/table-monitor.js";
import "./table-monitor.css";

type State = "empty" | "occupied" | "unknown";
type Table = {
  id: string;
  state: State;
  stateSince: string | null;
  observedAt: string | null;
  staffConfirmedAt: string | null;
  reminderDue: boolean;
  reminderSince: string | null;
};
type Snapshot = { source: "live" | "demo"; tables: Table[] };
type Mode = "stopped" | "live" | "demo";
const width = 160,
  height = 120;
const initialZones: Zone[] = [
  { id: "mesa-1", x: 0.05, y: 0.08, width: 0.4, height: 0.37 },
  { id: "mesa-2", x: 0.55, y: 0.08, width: 0.4, height: 0.37 },
  { id: "mesa-3", x: 0.05, y: 0.55, width: 0.4, height: 0.37 },
  { id: "mesa-4", x: 0.55, y: 0.55, width: 0.4, height: 0.37 },
];

function loadZones(): Zone[] {
  try {
    const saved = JSON.parse(localStorage.getItem("table-monitor-zones") ?? "null");
    if (Array.isArray(saved) && validZones(saved)) return saved;
  } catch {
    /* Storage may be unavailable. */
  }
  return initialZones;
}
function validZones(zones: Zone[]) {
  return (
    zones.length > 0 &&
    zones.length <= 20 &&
    new Set(zones.map((z) => z.id)).size === zones.length &&
    zones.every(
      (z) =>
        typeof z.id === "string" &&
        z.id.trim() === z.id &&
        z.id !== "" &&
        z.id.length <= 40 &&
        [z.x, z.y, z.width, z.height].every(Number.isFinite) &&
        z.x >= 0 &&
        z.y >= 0 &&
        Math.round((z.x + z.width) * width) - Math.round(z.x * width) >= 4 &&
        Math.round((z.y + z.height) * height) - Math.round(z.y * height) >= 4 &&
        z.x + z.width <= 1 &&
        z.y + z.height <= 1,
    )
  );
}
function synthetic(zones: Zone[], occupied: Set<string>) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#d8c8ad";
  ctx.fillRect(0, 0, width, height);
  for (const zone of zones) {
    ctx.save();
    ctx.translate(zone.x * width, zone.y * height);
    ctx.scale(zone.width * width, zone.height * height);
    ctx.fillStyle = "#975e43";
    ctx.fillRect(0.12, 0.05, 0.76, 0.48);
    ctx.fillStyle = "#907a63";
    ctx.fillRect(0.25, 0.58, 0.5, 0.31);
    if (occupied.has(zone.id)) {
      ctx.fillStyle = "#37596c";
      ctx.beginPath();
      ctx.ellipse(0.5, 0.70, 0.36, 0.23, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#513c34";
      ctx.beginPath();
      ctx.ellipse(0.5, 0.61, 0.13, 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  return ctx.getImageData(0, 0, width, height);
}

export default function TableMonitor() {
  const { language } = useI18n();
  const t = tableMonitorMessages[language];
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const demoCanvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const detector = useRef<((frame: Uint8ClampedArray) => Record<string, State>) | null>(null);
  const generation = useRef(0);
  const [publisherId] = useState(
    () =>
      globalThis.crypto?.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
  );
  const [mode, setMode] = useState<Mode>("stopped");
  const [zones, setZones] = useState<Zone[]>(loadZones);
  const zonesRef = useRef(zones);
  zonesRef.current = zones;
  const [badReference, setBadReference] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<"cameraError" | "disconnected" | null>(null);
  const [serviceError, setServiceError] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [detected, setDetected] = useState<Record<string, State>>({});
  const [demoOccupied, setDemoOccupied] = useState<Set<string>>(new Set());
  const valid = validZones(zones);
  const editingAllowed = mode === "stopped" || (mode === "live" && !ready);
  useEffect(() => {
    if (mode !== "demo" || !demoCanvas.current) return;
    demoCanvas.current.getContext("2d")?.putImageData(synthetic(zones, demoOccupied), 0, 0);
  }, [mode, zones, demoOccupied]);
  useEffect(() => {
    if (valid)
      try {
        localStorage.setItem("table-monitor-zones", JSON.stringify(zones));
      } catch {
        /* Storage is optional. */
      }
  }, [zones, valid]);
  const stop = () => {
    generation.current++;
    const previous = stream.current;
    stream.current = null;
    if (mode !== "stopped" && valid)
      void fetch("/api/table-monitor/observations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          source: mode,
          publisherId,
          observations: zones.map((z) => ({ id: z.id, state: "unknown" })),
        }),
      }).catch(() => {});
    previous?.getTracks().forEach((track) => track.stop());
    if (video.current) video.current.srcObject = null;
    detector.current = null;
    setBadReference([]);
    setReady(false);
    setMode("stopped");
    setDetected({});
  };
  useEffect(
    () => () => {
      generation.current++;
      stream.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );
  const startCamera = async () => {
    stop();
    setSnapshot(null);
    setError(null);
    const request = generation.current;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unavailable");
      const acquired = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", frameRate: { ideal: 5, max: 10 } },
        audio: false,
      });
      if (request !== generation.current) {
        acquired.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = acquired;
      acquired.getVideoTracks().forEach((track) => {
        track.onended = () => {
          if (stream.current === acquired) {
            stop();
            setError("disconnected");
          }
        };
      });
      if (video.current) {
        video.current.srcObject = acquired;
        await video.current.play();
      }
      if (request !== generation.current) {
        acquired.getTracks().forEach((track) => track.stop());
        return;
      }
      setMode("live");
    } catch {
      if (request === generation.current) {
        stop();
        setError("cameraError");
      }
    }
  };
  const startDemo = async () => {
    stop();
    setSnapshot(null);
    setError(null);
    const request = generation.current;
    if (!valid) return;
    try {
      const response = await fetch("/api/table-monitor/observations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          source: "demo",
          publisherId,
          observations: zones.map((z) => ({ id: z.id, state: "unknown" })),
        }),
      });
      if (!response.ok) throw new Error("service unavailable");
      const data: Snapshot = await response.json();
      if (request !== generation.current || zonesRef.current !== zones) return;
      setSnapshot(data);
      setServiceError(false);
      setDemoOccupied(new Set());
      const frame = synthetic(zones, new Set()).data;
      if (!setReference(frame)) return;
      setMode("demo");
    } catch {
      if (request === generation.current) setServiceError(true);
    }
  };
  const setReference = (frame: Uint8ClampedArray) => {
    const prepared = prepareTableDetector(frame, width, height, zones);
    const check = prepared(frame);
    const bad = zones.filter((zone) => check[zone.id] !== "empty").map((zone) => zone.id);
    setBadReference(bad);
    if (bad.length) { detector.current = null; setReady(false); return false; }
    detector.current = prepared;
    setReady(true);
    return true;
  };
  const capture = () => {
    const v = video.current;
    const c = canvas.current;
    const ctx = c?.getContext("2d", { willReadFrequently: true });
    if (!v || !ctx || v.readyState < 2 || !v.videoWidth) return;
    ctx.drawImage(v, 0, 0, width, height);
    setReference(ctx.getImageData(0, 0, width, height).data);
  };
  useEffect(() => {
    if (mode === "stopped") return;
    let active = true;
    let busy = false;
    let lastVideoTime = -1;
    let lastVideoChange = Date.now();
    const controller = new AbortController();
    const source = mode;
    const tick = async () => {
      if (busy) return;
      busy = true;
      let states: Record<string, State> = Object.fromEntries(zones.map((z) => [z.id, "unknown"]));
      try {
        let frame: Uint8ClampedArray | null = null;
        if (source === "demo") frame = synthetic(zones, demoOccupied).data;
        else if (
          video.current &&
          video.current.readyState >= 2 &&
          video.current.videoWidth &&
          canvas.current
        ) {
          const ctx = canvas.current.getContext("2d", { willReadFrequently: true });
          if (video.current.currentTime !== lastVideoTime) {
            lastVideoTime = video.current.currentTime;
            lastVideoChange = Date.now();
          }
          if (ctx && Date.now() - lastVideoChange < 3000) {
            ctx.drawImage(video.current, 0, 0, width, height);
            frame = ctx.getImageData(0, 0, width, height).data;
          }
        }
        if (!valid) {
          if (active) setSnapshot(null);
          return;
        }
        if (frame && detector.current) states = detector.current(frame);
        if (active) setDetected(states);
        const response = await fetch("/api/table-monitor/observations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
          body: JSON.stringify({
            source,
            publisherId,
            observations: zones.map((z) => ({ id: z.id, state: states[z.id] ?? "unknown" })),
          }),
        });
        if (!response.ok) throw new Error("service unavailable");
        const data: Snapshot = await response.json();
        if (active) {
          setSnapshot(data);
          setServiceError(false);
        }
      } catch {
        if (active) {
          setSnapshot(null);
          setServiceError(true);
        }
      } finally {
        busy = false;
      }
    };
    void tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [mode, zones, demoOccupied, valid, ready]);
  useEffect(() => {
    if (mode !== "stopped") return;
    let active = true;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const response = await fetch("/api/table-monitor?source=live", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
        });
        if (!response.ok) throw new Error();
        const data: Snapshot = await response.json();
        if (active) {
          setSnapshot(data);
          setServiceError(false);
        }
      } catch {
        if (active) {
          setSnapshot(null);
          setServiceError(true);
        }
      }
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [mode]);
  const confirm = async (table: Table) => {
    try {
      const response = await fetch("/api/table-monitor/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          source: mode === "demo" ? "demo" : "live",
          id: table.id,
          stateSince: table.stateSince,
        }),
      });
      if (!response.ok) throw new Error("service unavailable");
      setSnapshot(await response.json());
      setServiceError(false);
    } catch {
      setSnapshot(null);
      setServiceError(true);
    }
  };
  const updateZone = (index: number, key: keyof Zone, value: string) =>
    setZones((current) =>
      current.map((zone, i) =>
        i === index ? { ...zone, [key]: key === "id" ? value : value === "" ? NaN : Number(value) } : zone,
      ),
    );
  return (
    <section className="table-monitor" aria-labelledby="table-monitor-title">
      <h1 id="table-monitor-title">{t.title}</h1>
      <p>{t.intro}</p>
      <div className="table-monitor-actions">
        <button type="button" onClick={startCamera}>
          {t.start}
        </button>
        <button type="button" onClick={() => void startDemo()}>
          {t.demo}
        </button>
        <button type="button" onClick={stop} disabled={mode === "stopped"}>
          {t.stop}
        </button>
        <button
          type="button"
          onClick={capture}
          disabled={
            mode !== "live" ||
            ready ||
            !valid ||
            !snapshot ||
            snapshot.source !== "live" ||
            zones.some(
              (z) => !snapshot.tables.some((table) => table.id === z.id && table.state === "unknown"),
            )
          }
        >
          {t.calibrate}
        </button>
      </div>
      <p role="status">
        {t.source}:{" "}
        {mode === "live"
          ? t.live
          : mode === "demo"
            ? t.demoSource
            : language === "es"
              ? "Vista en vivo · cámara local detenida"
              : "Live view · local camera stopped"}{" "}
        {mode === "live" && `· ${ready ? t.calibrated : t.needsReference}`}
      </p>
      {error && <p role="alert">{t[error]}</p>}
      {serviceError && <p role="alert">{t.serviceError}</p>}
      {!valid && <p role="alert">{t.invalid}</p>}
      {badReference.length > 0 && <p role="alert">{t.badReference} {badReference.join(", ")}</p>}
      <div
        className="table-monitor-preview"
        aria-label={t.source}
        onPointerDown={(e) => {
          if (!editingAllowed) return;
          const r = e.currentTarget.getBoundingClientRect();
          drag.current = {
            x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
            y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={(e) => {
          if (!editingAllowed || !drag.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
            y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
          const start = drag.current;
          drag.current = null;
          if (Math.abs(x - start.x) < 0.03 || Math.abs(y - start.y) < 0.04) return;
          setZones((current) =>
            current.map((z, i) =>
              i === selected
                ? {
                    ...z,
                    x: Math.min(x, start.x),
                    y: Math.min(y, start.y),
                    width: Math.abs(x - start.x),
                    height: Math.abs(y - start.y),
                  }
                : z,
            ),
          );
        }}
      >
        <video ref={video} muted playsInline style={{ display: mode === "live" ? "block" : "none" }} />
        <canvas
          ref={demoCanvas}
          width={width}
          height={height}
          className="table-monitor-demo"
          style={{ display: mode === "demo" ? "block" : "none" }}
        />
        {mode === "stopped" && <div className="table-monitor-placeholder">{t.stopped}</div>}
        {zones.map(
          (z, i) =>
            Number.isFinite(z.x + z.y + z.width + z.height) && (
              <span
                key={i}
                className={`table-monitor-zone ${detected[z.id] ?? "unknown"}`}
                style={{
                  left: `${z.x * 100}%`,
                  top: `${z.y * 100}%`,
                  width: `${z.width * 100}%`,
                  height: `${z.height * 100}%`,
                }}
              >
                {z.id}
              </span>
            ),
        )}
      </div>
      <canvas ref={canvas} width={width} height={height} hidden />
      {mode === "demo" && (
        <div>
          <p>{t.demoHelp}</p>
          {zones.map((z) => (
            <label key={z.id} className="table-monitor-toggle">
              <input
                type="checkbox"
                checked={demoOccupied.has(z.id)}
                onChange={(event) =>
                  setDemoOccupied((current) => {
                    const next = new Set(current);
                    if (event.target.checked) next.add(z.id);
                    else next.delete(z.id);
                    return next;
                  })
                }
              />
              {z.id}
            </label>
          ))}
        </div>
      )}
      <details>
        <summary>{t.zones}</summary>
        <p>{t.zoneHelp}</p>
        <p>
          {language === "es"
            ? "Detén el monitor o inicia la cámara sin calibrar para editar zonas. Captura una referencia vacía después de editarlas."
            : "Stop the monitor or start the camera without calibrating to edit zones. Capture an empty reference after editing."}
        </p>
        <fieldset disabled={!editingAllowed}>
          <p>
            {language === "es"
              ? "Selecciona una mesa y arrastra en la imagen para dibujar su zona."
              : "Select a table and drag on the image to draw its zone."}
          </p>
          <label>
            {t.table}{" "}
            <select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
              {zones.map((z, i) => (
                <option value={i} key={i}>
                  {z.id}
                </option>
              ))}
            </select>
          </label>{" "}
          <button
            type="button"
            disabled={zones.length >= 20}
            onClick={() => {
              const used = new Set(zones.map((z) => z.id));
              let n = 1;
              while (used.has(`mesa-${n}`)) n++;
              setZones([...zones, { id: `mesa-${n}`, x: 0.1, y: 0.1, width: 0.3, height: 0.3 }]);
              setSelected(zones.length);
            }}
          >
            {language === "es" ? "Añadir mesa" : "Add table"}
          </button>{" "}
          <button
            type="button"
            disabled={zones.length <= 1}
            onClick={() => {
              setZones(zones.filter((_, i) => i !== selected));
              setSelected(0);
            }}
          >
            {language === "es" ? "Quitar mesa seleccionada" : "Remove selected table"}
          </button>{" "}
          <button
            type="button"
            onClick={() => {
              setZones(initialZones);
              setSelected(0);
            }}
          >
            {t.reset}
          </button>
          {zones.map(
            (z, i) =>
              i === selected && (
                <fieldset className="table-zone-fields" key={i}>
                  <legend>
                    {t.table} {i + 1}
                  </legend>
                  <label>
                    {t.id}
                    <input value={z.id} onChange={(e) => updateZone(i, "id", e.target.value)} />
                  </label>
                  {(["x", "y", "width", "height"] as const).map((key) => (
                    <label key={key}>
                      {t[key]}
                      <input
                        type="number"
                        min="0"
                        max="1"
                        step="0.01"
                        value={Number.isFinite(z[key]) ? z[key] : ""}
                        onChange={(e) => updateZone(i, key, e.target.value)}
                      />
                    </label>
                  ))}
                </fieldset>
              ),
          )}
        </fieldset>
      </details>
      <div aria-live="polite">
        {!snapshot ||
        (mode === "live" && !ready) ||
        snapshot.source !== (mode === "stopped" ? "live" : mode) ? (
          <p>{t.loading}</p>
        ) : (
          <ul className="table-monitor-list">
            {snapshot.tables.map((table) => (
              <li key={table.id}>
                <strong>{table.id}</strong> · {t[table.state]}{" "}
                {table.reminderDue && <strong className="table-reminder">· {t.due}</strong>}{" "}
                {table.staffConfirmedAt && <span>· {t.confirmed}</span>}{" "}
                <button
                  type="button"
                  disabled={table.state !== "occupied" || !!table.staffConfirmedAt}
                  onClick={() => void confirm(table)}
                >
                  {t.confirm}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
