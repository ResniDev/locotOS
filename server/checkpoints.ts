import { readFileSync } from "node:fs";
import type { z } from "zod";
import * as contract from "../shared/contract.js";
import { createApp, demoPins } from "./app.js";
import type { Db } from "./db.js";
import type { Store } from "./store.js";

export const checkpoints = ["opening", "after-quote", "after-orders", "after-service", "after-approval"] as const;
type Checkpoint = typeof checkpoints[number];

export async function restoreCheckpoint(db: Db | Store, checkpoint: Checkpoint) {
  if (checkpoint === "opening") return;

  const fixture = JSON.parse(readFileSync(new URL("../shared/examples/scenario.expected.json", import.meta.url), "utf8"));
  const quote = contract.quoteRequest.parse(fixture.quote);
  const sales = contract.saleRequest.array().parse(fixture.sales);
  const app = createApp(db);
  const cookies = new Map<contract.Role, string>();
  async function post(role: contract.Role, path: string, body: unknown) {
    if (!cookies.has(role)) {
      const session = await app.request("/api/session", { method: "POST", body: JSON.stringify({ role, pin: demoPins[role] }) });
      const cookie = session.headers.get("set-cookie");
      if (!session.ok || !cookie) throw new Error(`Could not sign in as ${role}`);
      cookies.set(role, cookie.split(";")[0]);
    }
    const response = await app.request("/api" + path, {
      method: "POST", headers: { cookie: cookies.get(role)! }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
    return response.json();
  }

  await post("manager", "/quotes", quote);
  if (checkpoint === "after-quote") return;

  const orders: z.infer<typeof contract.saleResponse>[] = [];
  for (const sale of sales) orders.push(contract.saleResponse.parse(await post("cashier", "/sales", sale)));
  if (checkpoint === "after-orders") return;

  for (const order of orders) {
    for (const ticket of order.tickets) {
      const path = `/tickets/${ticket.id}/transition`;
      await post(ticket.station, path, { expectedStatus: "pending", to: "in_preparation" });
      await post(ticket.station, path, { expectedStatus: "in_preparation", to: "ready" });
    }
  }
  if (checkpoint === "after-service") return;

  const input = { orderNumbers: orders.map(order => order.number), budgetBs: "110", endAboveMinimum: false };
  const { inputVersion } = contract.purchaseResult.parse(await post("manager", "/purchase-plans/calculate", input));
  const { id } = contract.proposalResponse.parse(await post("manager", "/purchase-proposals", { input, inputVersion, method: "form" }));
  await post("manager", `/purchase-proposals/${id}/approve`, { inputVersion });
}
