import { getRequestListener } from "@hono/node-server";
import { createApp } from "../server/app.js";
import { openSupabasePostgres } from "../server/postgres.js";

async function openApp() {
  const url = process.env.LOCOTOS_DATABASE_URL;
  if (!url) throw new Error("LOCOTOS_DATABASE_URL is required for the hosted app.");
  const { store } = await openSupabasePostgres(url);
  return createApp(store, undefined, { secureSessionCookie: true, enableTableMonitor: false });
}

let app: ReturnType<typeof openApp> | undefined;

export default getRequestListener(async request => {
  const url = new URL(request.url);
  const route = url.searchParams.get("__locotos_route");
  if (url.pathname === "/api/locotos" && route) {
    url.pathname = "/api/" + route;
    url.searchParams.delete("__locotos_route");
    request = new Request(url, request);
  }
  if (request.method === "GET" && ["/api/evidence-results", "/evidence/results"].includes(url.pathname)) {
    return Response.json(null, { headers: { "Cache-Control": "no-store" } });
  }

  app ??= openApp().catch(error => {
    app = undefined;
    throw error;
  });
  try {
    const response = await (await app).fetch(request);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    console.error("Could not serve the hosted locotOS API.");
    return Response.json({ error: { code: "INTERNAL", message: "Hosted app unavailable" } }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}, { overrideGlobalObjects: false });
