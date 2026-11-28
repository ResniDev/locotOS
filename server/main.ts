import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { networkInterfaces } from "node:os";
import { createApp } from "./app.js";

const app = createApp();
app.get("/evidence/results", c => {
  const directory = "evals/results";
  const latest = (existsSync(directory) ? readdirSync(directory) : undefined)?.filter(name=>name.endsWith(".json"))
    .map(name=>join(directory,name)).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0];
  if (!latest) return c.json(null);
  const {date,provider,model,metrics} = JSON.parse(readFileSync(latest,"utf8"));
  return c.json({date,provider,model,metrics});
});
app.use("/assets/*",serveStatic({ root: "./dist" }));
for (const route of ["/","/cashier","/kitchen","/bar","/manager","/manager/inventory/:id","/evidence"]) {
  app.get(route,serveStatic({ path: "./dist/index.html" }));
}
const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, hostname: "0.0.0.0", port }, () => {
  console.log(`locotOS http://localhost:${port}`);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (!address.internal && address.family === "IPv4") console.log(`LAN http://${address.address}:${port}/cashier`);
    }
  }
});
