import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createApp, demoPins } from "./app.js";
import { openDatabase } from "./db.js";
import { openEmbeddedPostgres } from "./postgres.js";
import { createTableMonitor } from "./table-monitor.js";

test("demotes stale evidence to unknown and rejects confirmations from a previous occupancy", () => {
  let clock = 0;
  const monitor = createTableMonitor(() => clock);
  const observe = (state: "occupied" | "empty" | "unknown") => monitor.observe({
    source: "demo", observations: [{ id: "mesa-1", state }],
  }, "camera");
  const table = () => monitor.snapshot("demo").tables[0];

  observe("occupied");
  clock = 1_000;
  observe("empty");
  clock = 2_000;
  observe("occupied");
  expect(table().state).toBe("unknown");
  clock = 4_000;
  observe("occupied");
  const first = { source: "demo" as const, id: "mesa-1", stateSince: table().stateSince! };
  expect(table()).toMatchObject({ state: "occupied", reminderDue: false });

  clock = 9_999;
  observe("occupied");
  expect(table().reminderDue).toBe(false);
  clock = 10_000;
  expect(table().reminderDue).toBe(true);
  expect(monitor.confirm(first)).toBe("confirmed");
  expect(table()).toMatchObject({ reminderDue: false, staffConfirmedAt: new Date(clock).toISOString() });
  expect(monitor.snapshot("live").tables).toEqual([]);

  clock = 17_999;
  expect(table()).toMatchObject({ state: "unknown", reminderDue: false, staffConfirmedAt: null });
  observe("occupied");
  clock += 2_000;
  observe("occupied");
  expect(table().state).toBe("occupied");
  expect(monitor.confirm(first)).toBe("changed");
  observe("unknown");
  expect(table().state).toBe("unknown");
});

test("live reminders use elapsed time", () => {
  let clock = 1_000;
  const monitor = createTableMonitor(() => clock);
  const observe = () => monitor.observe({ source: "live", observations: [{ id: "mesa-2", state: "occupied" }] }, "camera");
  observe();
  while (clock < 90_000) {
    clock += 1_000;
    observe();
  }
  expect(monitor.snapshot("live").tables[0].reminderDue).toBe(false);
  clock = 91_000;
  expect(monitor.snapshot("live").tables[0].reminderDue).toBe(true);
});

test("authorized stations share observations, exclude competing publishers and leave sales untouched", async () => {
  const db = openDatabase(":memory:");
  try {
    const app = createApp(db);
    const signIn = async (role: keyof typeof demoPins) => {
      const session = await app.request("/api/session", { method: "POST", body: JSON.stringify({ role, pin: demoPins[role] }) });
      expect(session.status).toBe(200);
      return session.headers.get("set-cookie")!.split(";")[0];
    };
    const manager = await signIn("manager");
    const cashier = await signIn("cashier");
    const kitchen = await signIn("kitchen");
    const publish = (cookie: string, publisherId: string, source = "live") => app.request("/api/table-monitor/observations", {
      method: "POST", headers: { cookie }, body: JSON.stringify({ source, publisherId, observations: [{ id: "mesa-1", state: "occupied" }] }),
    });
    expect((await publish(manager, "camera-a")).status).toBe(200);
    expect((await publish(manager, "camera-b")).status).toBe(409);
    expect((await publish(cashier, "camera-a")).status).toBe(403);
    expect((await publish(manager, "camera-b", "demo")).status).toBe(200);
    const status = await app.request("/api/table-monitor", { headers: { cookie: cashier } });
    expect(await status.json()).toMatchObject({ source: "live", tables: [{ id: "mesa-1", state: "unknown" }] });
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect((await app.request("/api/table-monitor", { headers: { cookie: kitchen } })).status).toBe(403);
    const hosted = createApp(db, undefined, { enableTableMonitor: false });
    expect((await hosted.request("/api/table-monitor", { headers: { cookie: cashier } })).status).toBe(503);
    expect(db.prepare("SELECT COUNT(*) FROM sales").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

test.each(["SQLite", "Postgres"])("%s suppresses reminders for accepted and delivered sales during the visit", async backend => {
  const directory = await mkdtemp(join(tmpdir(), "locotos-monitor-"));
  const database = backend === "SQLite" ? openDatabase(":memory:") : await openEmbeddedPostgres(join(directory, "db"));
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const app = createApp("store" in database ? database.store : database);
    const start = new Date("2026-11-28T12:00:00.000Z").getTime();
    vi.setSystemTime(start);
    const signIn = async (role: keyof typeof demoPins) => {
      const response = await app.request("/api/session", { method: "POST", body: JSON.stringify({ role, pin: demoPins[role] }) });
      return response.headers.get("set-cookie")!.split(";")[0];
    };
    const manager = await signIn("manager");
    const cashier = await signIn("cashier");
    const kitchen = await signIn("kitchen");
    const post = (path: string, cookie: string, body: unknown) => app.request(path, {
      method: "POST", headers: { cookie }, body: JSON.stringify(body),
    });
    for (let elapsed = 0; elapsed <= 90_000; elapsed += 6_000) {
      vi.setSystemTime(start + elapsed);
      const response = await post("/api/table-monitor/observations", manager, {
        source: "live", observations: [{ id: "mesa-1", state: "occupied" }],
      });
      expect(response.status).toBe(200);
    }
    const table = async () => {
      const response = await app.request("/api/table-monitor", { headers: { cookie: cashier } });
      expect(response.status).toBe(200);
      return (await response.json()).tables[0];
    };
    expect((await table()).reminderDue).toBe(true);
    const accepted = await post("/api/sales", cashier, {
      idempotencyKey: "table-monitor-test", mode: "table", table: 1, lines: [{ productId: "PROD-01", qty: 1 }],
    });
    expect(accepted.status).toBe(201);
    const sale = await accepted.json();
    expect((await table()).reminderDue).toBe(false);
    const ticketPath = `/api/tickets/${sale.tickets[0].id}/transition`;
    expect((await post(ticketPath, kitchen, { expectedStatus: "pending", to: "in_preparation" })).status).toBe(200);
    expect((await post(ticketPath, kitchen, { expectedStatus: "in_preparation", to: "ready" })).status).toBe(200);
    expect((await post(`/api/sales/${sale.number}/deliver`, cashier, {})).status).toBe(200);
    expect((await table()).reminderDue).toBe(false);
  } finally {
    vi.useRealTimers();
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
