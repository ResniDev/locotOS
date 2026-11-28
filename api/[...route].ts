import { getRequestListener } from "@hono/node-server";
import { createApp } from "../server/app.js";
import { openSupabasePostgres } from "../server/postgres.js";

async function openApp() {
  const url = process.env.LOCOTOS_DATABASE_URL;
  if (!url) throw new Error("LOCOTOS_DATABASE_URL is required for the hosted app.");
  const { store } = await openSupabasePostgres(url);
  return createApp(store, undefined, { secureSessionCookie: true });
}

let app: ReturnType<typeof openApp> | undefined;

export default getRequestListener(async request => {
  const path = new URL(request.url).pathname;
  if (request.method === "GET" && (path === "/api/evidence-results" || path === "/evidence/results")) {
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
