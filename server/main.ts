import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { createLanJoins, printLanJoins, selectLanIp } from "./lan.js";
import { openRuntimeStore } from "./runtime-store.js";

const lanIp = selectLanIp();
const port = Number(process.env.PORT ?? 3000);
let joins: ReturnType<typeof createLanJoins> = Promise.resolve([]);
const database = await openRuntimeStore();
const app = createApp(database.store);
app.get("/api/manager/lan-joins", async c => {
  if (c.get("role") !== "manager") {
    return c.json({ error: { code: "FORBIDDEN_ROLE", message: "This session cannot perform this action" } }, 403);
  }
  c.header("Cache-Control", "no-store");
  return c.json(await joins);
});
app.get("/evidence/results", c => {
  const directory = "evals/results";
  const latest = (existsSync(directory) ? readdirSync(directory) : undefined)?.filter(name=>name.endsWith(".json"))
    .map(name=>join(directory,name)).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0];
  if (!latest) return c.json(null);
  const {date,provider,model,metrics} = JSON.parse(readFileSync(latest,"utf8"));
  return c.json({date,provider,model,metrics});
});
app.use("/assets/*",serveStatic({ root: "./dist" }));
for (const route of ["/","/cashier","/kitchen","/bar","/manager","/manager/inventory/:id","/manager/purchase","/manager/tables","/evidence"]) {
  app.get(route,serveStatic({ path: "./dist/index.html" }));
}
const server = serve({ fetch: app.fetch, hostname: "0.0.0.0", port }, ({ port }) => {
  console.log(`locotOS http://localhost:${port}`);
  if (lanIp) joins = createLanJoins(lanIp, port);
  void joins.then(printLanJoins).catch(error => console.error("Could not print LAN QR codes", error));
});
function stop() {
  server.close(() => { void database.close().catch(() => { process.exitCode = 1; }); });
  if ("closeAllConnections" in server) server.closeAllConnections();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
