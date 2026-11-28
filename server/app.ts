import { randomUUID, createHash } from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import * as contract from "../shared/contract.js";
import { isLocalQuoteUnit, normalizeLocalQuote, normalizeQuote } from "../shared/money.js";
import { products, suppliers } from "../shared/seed.js";
import { openDatabase, bumpVersion, quoteOrder, stock, version, type Db } from "./db.js";
import { sqliteStore, Store } from "./store.js";
import { batchFromOrders, calculatePurchase, requirements } from "./purchase.js";
import { pricingScenarios, quoteCosts, recipeCost } from "./pricing.js";

import { createQuoteCapture } from "./ai/quotes.js";
import { configuredProviders, createAssistant, type ProviderResult } from "./ai/assistant.js";
import { confirmationRequest, createTableMonitor, monitorSource, observationRequest, salesTableNumber } from "./table-monitor.js";

const demoSessionSeconds = 12 * 60 * 60;
const sessionHash = (token: string) => createHash("sha256").update(token).digest("hex");
type Code = z.infer<typeof contract.errorEnvelope>["error"]["code"];

class ApiError extends Error {
  constructor(public status: 401 | 403 | 404 | 409 | 422 | 503, public code: Code, message: string, public details?: unknown) {
    super(message);
  }
}

export function createApp(
  database: Db | Store = openDatabase(),
  provider?: (prompt: string, context: unknown) => Promise<ProviderResult>,
  { secureSessionCookie = false, enableTableMonitor = true } = {},
) {
  const db = database instanceof Store ? database : sqliteStore(database);
  const app = new Hono<{ Variables: { role: contract.Role } }>();
  const findSession = db.prepare<[string, string], contract.Role>(
    "SELECT role FROM demo_sessions WHERE tokenHash=? AND expiresAt>?",
  ).pluck();
  const replaceSession = db.transaction(async (previous: string | undefined, session: string, role: contract.Role) => {
    const now = new Date();
    await db.prepare("DELETE FROM demo_sessions WHERE expiresAt<=?").run(now.toISOString());
    if (previous) await db.prepare("DELETE FROM demo_sessions WHERE tokenHash=?").run(sessionHash(previous));
    const expiresAt = new Date(now.getTime() + demoSessionSeconds * 1000).toISOString();
    await db.prepare("INSERT INTO demo_sessions VALUES (?,?,?)").run(sessionHash(session),role,expiresAt);
  });
  const listeners = new Set<(event: z.infer<typeof contract.event>) => void>();
  const emit = async (type: z.infer<typeof contract.event>["type"], refId: string) => {
    if (!listeners.size) return;
    try {
      const event = { type, refId, stateVersion: await version(db) };
      for (const listen of listeners) listen(event);
    } catch {
      // A failed notification must not turn a committed write into a failed response.
      console.warn("Could not broadcast a committed locotOS change.");
    }
  };
  const requireRole = (role: contract.Role, ...allowed: contract.Role[]) => {
    if (!allowed.includes(role)) throw new ApiError(403, "FORBIDDEN_ROLE", "This session cannot perform this action");
  };
  const notFound = (message: string): never => { throw new ApiError(404,"NOT_FOUND",message); };
  const validation = (message: string, details?: unknown): never => { throw new ApiError(422,"VALIDATION",message,details); };
  const json = async (request: { json: () => Promise<unknown> }) => {
    try { return await request.json(); } catch { return validation("Expected a JSON body"); }
  };
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message, details: error.details } },error.status);
    if (error instanceof z.ZodError) return c.json({ error: { code: "VALIDATION", message: "Invalid input", details: error.issues } },422);
    if (error instanceof RangeError) return c.json({ error: { code: "VALIDATION", message: error.message } },422);
    console.error(error);
    return c.json({ error: { code: "INTERNAL", message: "Unexpected server error" } },500);
  });

  app.post("/api/session", async c => {
    const { role } = contract.signIn.parse(await json(c.req));
    const previous = getCookie(c,"locotos");
    if (previous && await findSession.get(sessionHash(previous),new Date().toISOString()) === role) return c.json({ role });
    const session = randomUUID();
    await replaceSession.immediate(previous,session,role);
    setCookie(c,"locotos",session,{ httpOnly:true, secure:secureSessionCookie, sameSite:"Strict", path:"/", maxAge:demoSessionSeconds });
    return c.json({ role });
  });
  app.use("/api/*", async (c,next) => {
    const token = getCookie(c,"locotos");
    const role = token && await findSession.get(sessionHash(token),new Date().toISOString());
    if (!role) throw new ApiError(401,"UNAUTHENTICATED","Sign in to continue");
    c.set("role",role);
    try {
      await next();
    } catch (error) {
      // Manually constructed Zod errors need wrapping for Hono's native Error handler.
      if (error instanceof z.ZodError) return validation("Invalid input",error.issues);
      throw error;
    }
  });
  app.get("/api/session", c => c.json({ role: c.get("role") }));

  const tableMonitor = createTableMonitor();
  async function tableSnapshot(source: z.infer<typeof monitorSource>) {
    const snapshot = tableMonitor.snapshot(source);
    if (source === "demo") return snapshot;
    const numbers = [...new Set(snapshot.tables.flatMap(table => {
      const number = salesTableNumber(table.id);
      return table.reminderDue && number !== undefined ? [number] : [];
    }))];
    if (!numbers.length) return snapshot;
    const orders = await db.prepare<number[], { tableNumber: number; openCount: number; latestAt: string }>(`
      SELECT tableNumber AS "tableNumber", SUM(CASE WHEN deliveredAt IS NULL THEN 1 ELSE 0 END) AS "openCount",
        MAX(at) AS "latestAt"
      FROM sales WHERE mode='table' AND tableNumber IN (${numbers.map(() => "?").join(",")}) GROUP BY tableNumber
    `).all(...numbers);
    const matchingOrders = new Map(orders.map(order => [
      order.tableNumber, { open: Number(order.openCount) > 0, latestAt: Date.parse(order.latestAt) },
    ]));
    return {
      ...snapshot,
      tables: snapshot.tables.map(table => {
        const order = matchingOrders.get(salesTableNumber(table.id) ?? 0);
        if (table.reminderDue && table.stateSince && order && (order.open || order.latestAt >= Date.parse(table.stateSince))) {
          return { ...table, reminderDue: false, reminderSince: null };
        }
        return table;
      }),
    };
  }
  app.use("/api/table-monitor/*", async (c, next) => {
    requireRole(c.get("role"), "cashier", "manager");
    c.header("Cache-Control", "no-store");
    if (!enableTableMonitor) throw new ApiError(503, "UNAVAILABLE", "Table monitoring requires a running restaurant server");
    await next();
  });
  app.get("/api/table-monitor", async c => {
    const source = monitorSource.parse(c.req.query("source") ?? "live");
    return c.json(await tableSnapshot(source));
  });
  app.post("/api/table-monitor/observations", async c => {
    requireRole(c.get("role"), "manager");
    const request = observationRequest.parse(await json(c.req));
    const publisher = sessionHash(`${getCookie(c, "locotos")}:${request.publisherId ?? ""}`);
    if (!tableMonitor.observe(request, publisher)) {
      throw new ApiError(409, "INVALID_TRANSITION", "Another device is publishing observations for this feed");
    }
    return c.json(await tableSnapshot(request.source));
  });
  app.post("/api/table-monitor/confirm", async c => {
    const request = confirmationRequest.parse(await json(c.req));
    const result = tableMonitor.confirm(request);
    if (result === "missing") return notFound("Table not found");
    if (result === "changed") throw new ApiError(409, "INVALID_TRANSITION", "The table's occupancy changed before confirmation");
    return c.json(await tableSnapshot(request.source));
  });

  app.get("/api/menu", async c => {
    const balances = new Map((await stock(db)).map(supply => [supply.id, supply.onHand]));
    return c.json({
      products: products.map(product => {
        const availability = (mode: contract.Batch[number]["mode"]) => {
          let limit: { portions: number; limitingSupplyId: string; onHand: number } | undefined;
          for (const [supplyId, qty] of requirements([{ productId: product.id, qty: 1, mode }])) {
            const onHand = balances.get(supplyId) ?? 0;
            const portions = Math.floor(Math.max(0, onHand) / qty);
            if (!limit || portions < limit.portions) limit = { portions, limitingSupplyId: supplyId, onHand };
          }
          if (!limit) throw new Error(`Missing recipe for ${product.id}`);
          return limit;
        };
        return { ...product, availability: { table: availability("table"), takeaway: availability("takeaway") } };
      }),
    });
  });

  const readSale = (number: number) => db.transaction(async () => {
    const sale = await db.prepare(`SELECT number,mode,tableNumber AS "table",total,cost,stateVersion,at,CASE WHEN deliveredAt IS NOT NULL THEN 'delivered' WHEN EXISTS(SELECT 1 FROM tickets WHERE saleNumber=sales.number AND status!='ready') THEN 'open' ELSE 'ready' END AS status FROM sales WHERE number=?`).get(number);
    return {
      ...(sale as object),
      lines: await db.prepare("SELECT productId,qty,price,cost FROM sale_lines WHERE saleNumber=? ORDER BY id").all(number),
      tickets: await db.prepare("SELECT id,station,status,readyAt FROM tickets WHERE saleNumber=? ORDER BY id").all(number),
    };
  })();

  app.post("/api/sales", async c => {
    requireRole(c.get("role"),"cashier");
    const sale = contract.saleRequest.parse(await json(c.req));
    const { idempotencyKey, ...payload } = sale;
    const requestHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const accepted = await db.transaction(async () => {
      const existing = await db.prepare<[string], { number: number; requestHash: string }>("SELECT number,requestHash FROM sales WHERE idempotencyKey=?").get(idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409,"IDEMPOTENCY_KEY_REUSED","The key belongs to another order");
        return { number: existing.number, created: false };
      }
      const inventory = new Map((await stock(db)).map(s => [s.id,s]));
      const needed = requirements(sale.lines.map(line => ({ ...line, mode: sale.mode })));
      const shortages = [...needed].flatMap(([supplyId,needed]) => {
        const available = inventory.get(supplyId)!.onHand;
        return needed > available ? [{ supplyId,needed,available }] : [];
      });
      if (shortages.length) throw new ApiError(409,"INSUFFICIENT_STOCK","Insufficient stock",shortages);
      const lines = sale.lines.map(line => {
        const product = products.find(p => p.id === line.productId)!;
        const cost = [...requirements([{ ...line, qty: 1, mode: sale.mode }])].reduce((total,[id,qty]) => {
          const unitCost = inventory.get(id)!.unitCost;
          if (unitCost === null) return validation("Missing quote for " + id);
          return total + qty * unitCost;
        },0);
        return { ...line, price: product.price, station: product.station, cost };
      });
      const total = lines.reduce((sum,line) => sum + line.qty * line.price,0);
      const cost = lines.reduce((sum,line) => sum + line.qty * line.cost,0);
      const at = new Date().toISOString();
      const stateVersion = await bumpVersion(db);
      const number = (await db.prepare<(string | number | null)[], number>("INSERT INTO sales (idempotencyKey,requestHash,mode,tableNumber,total,cost,stateVersion,at) VALUES (?,?,?,?,?,?,?,?) RETURNING number")
        .pluck().get(idempotencyKey,requestHash,sale.mode,sale.table ?? null,total,cost,stateVersion,at))!;
      for (const line of lines) await db.prepare("INSERT INTO sale_lines (saleNumber,productId,qty,price,cost) VALUES (?,?,?,?,?)").run(number,line.productId,line.qty,line.price,line.cost);
      for (const station of new Set(lines.map(line => line.station))) await db.prepare("INSERT INTO tickets (saleNumber,station,status,pendingAt) VALUES (?,?,'pending',?)").run(number,station,at);
      for (const [id,qty] of needed) await db.prepare("INSERT INTO stock_movements (supplyId,delta,kind,refType,refId,actorRole,at) VALUES (?,?,'sale','sale',?,'cashier',?)").run(id,-qty,String(number),at);
      return { number, created: true };
    }).immediate();
    if (accepted.created) {
      await emit("sale.accepted",String(accepted.number));
      await emit("stock.changed",String(accepted.number));
    }
    return c.json(contract.saleResponse.parse(await readSale(accepted.number)),accepted.created ? 201 : 200);
  });
  app.get("/api/sales", async c => {
    requireRole(c.get("role"),"cashier","manager");
    return c.json(await db.transaction(async () => Promise.all((await db.prepare<[], number>("SELECT number FROM sales ORDER BY number DESC LIMIT 50").pluck().all()).map(readSale)))());
  });
  app.post("/api/sales/:number/deliver", async c => {
    requireRole(c.get("role"),"cashier");
    const number = Number(c.req.param("number"));
    if (!Number.isSafeInteger(number)) return notFound("Order not found");
    const delivered = await db.transaction(async () => {
      const sale = await db.prepare<[number], { deliveredAt: string | null }>("SELECT deliveredAt FROM sales WHERE number=?").get(number) ?? notFound("Order not found");
      if (sale.deliveredAt) return false;
      if (await db.prepare<[number], number>("SELECT COUNT(*) FROM tickets WHERE saleNumber=? AND status!='ready'").pluck().get(number)) throw new ApiError(409,"INVALID_TRANSITION","Every station must finish before delivery");
      await db.prepare("UPDATE sales SET deliveredAt=? WHERE number=?").run(new Date().toISOString(),number);
      return true;
    }).immediate();
    if (delivered) await emit("sale.delivered",String(number));
    return c.json(contract.saleResponse.parse(await readSale(number)));
  });
  app.get("/api/sales/by-key/:key", async c => {
    requireRole(c.get("role"),"cashier");
    const row = await db.prepare<[string], number>("SELECT number FROM sales WHERE idempotencyKey=?").pluck().get(c.req.param("key"));
    return c.json(contract.saleResponse.parse(await readSale(row ?? notFound("Order not found"))));
  });
  app.get("/api/tickets", async c => {
    const station = contract.station.parse(c.req.query("station"));
    requireRole(c.get("role"),"kitchen","bar","manager");
    if (c.get("role") !== "manager" && c.get("role") !== station) throw new ApiError(403,"FORBIDDEN_STATION","Choose your station");
    return c.json(await db.transaction(async () => {
      const tickets = await db.prepare<[string], { saleNumber:number }>(`
        SELECT t.*,s.mode,s.tableNumber AS "table",peer.readyAt AS peerReadyAt
        FROM tickets t
        JOIN sales s ON s.number=t.saleNumber
        LEFT JOIN tickets peer ON peer.saleNumber=t.saleNumber AND peer.station<>t.station AND peer.status='ready'
        WHERE t.station=? AND s.deliveredAt IS NULL
        ORDER BY CASE WHEN t.status<>'ready' AND peer.readyAt IS NOT NULL THEN 0 ELSE 1 END, t.id
      `).all(station);
      return Promise.all(tickets.map(async ticket => ({ ...ticket, lines: await db.prepare("SELECT sl.qty,p.name FROM sale_lines sl JOIN products p ON p.id=sl.productId WHERE sl.saleNumber=? AND p.station=? ORDER BY sl.id").all(ticket.saleNumber,station) })));
    })());
  });
  const steps = contract.ticketStatus.options;
  const stampColumn = { pending:"pendingAt", in_preparation:"inPreparationAt", ready:"readyAt" } as const;
  app.post("/api/tickets/:id/transition", async c => {
    const role = c.get("role");
    requireRole(role,"kitchen","bar");
    const { to, expectedStatus } = contract.transitionRequest.parse(await json(c.req));
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id)) return notFound("Ticket not found");
    const changed = await db.transaction(async () => {
      const ticket = await db.prepare<[number], { station: string; status: contract.TicketStatus; deliveredAt: string | null }>("SELECT t.station,t.status,s.deliveredAt FROM tickets t JOIN sales s ON s.number=t.saleNumber WHERE t.id=?").get(id) ?? notFound("Ticket not found");
      if (ticket.station !== role) throw new ApiError(403,"FORBIDDEN_STATION","Ticket belongs to another station");
      if (ticket.status === to) return false;
      if (ticket.status !== expectedStatus) throw new ApiError(409,"INVALID_TRANSITION","The ticket changed on another device",{ current: ticket.status });
      const step = steps.indexOf(to) - steps.indexOf(expectedStatus);
      if (Math.abs(step) !== 1 || ticket.deliveredAt) throw new ApiError(409,"INVALID_TRANSITION","Move the ticket one step at a time",{ current: ticket.status });
      // Undo clears the timestamp of the status being left so timers restart from the earlier step.
      if (step === 1) await db.prepare(`UPDATE tickets SET status=?,${stampColumn[to]}=? WHERE id=?`).run(to,new Date().toISOString(),id);
      else await db.prepare(`UPDATE tickets SET status=?,${stampColumn[expectedStatus]}=NULL WHERE id=?`).run(to,id);
      return true;
    }).immediate();
    if (changed) await emit("ticket.updated",String(id));
    return c.json({ id,status:to });
  });
  app.get("/api/events", c => streamSSE(c, async stream => {
    const listen = (event: z.infer<typeof contract.event>) => {
      void stream.writeSSE({ data: JSON.stringify(event) }).catch(() => stream.abort());
    };
    listeners.add(listen);
    try {
      await stream.writeSSE({ event: "connected", data: String(await version(db)) });
      while (!stream.aborted && !stream.closed) {
        await stream.sleep(5000);
        if (!stream.aborted && !stream.closed) await stream.writeSSE({ event: "heartbeat", data: String(await version(db)) });
      }
    } finally {
      listeners.delete(listen);
    }
  }));

  const quoteHistory = (supplyId?: string) => {
    const where = supplyId ? "WHERE supplyId=?" : "";
    return db.prepare(`SELECT id,supplyId,supplierId,price,unit,unitCost,effectiveAt,source,rawText
      FROM quotes ${where} ORDER BY effectiveAt DESC,${quoteOrder(db)} DESC`).all(...(supplyId ? [supplyId] : []));
  };

  const receivedQuantities = async () => {
    const quantities = new Map<string,number>();
    const receipts = await db.prepare<[],string>("SELECT lines FROM purchase_receipts").pluck().all();
    for (const receipt of receipts) {
      const lines: { supplyId:string; qtyReceived:number }[] = JSON.parse(receipt);
      for (const { supplyId,qtyReceived } of lines) {
        quantities.set(supplyId,(quantities.get(supplyId) ?? 0) + qtyReceived);
      }
    }
    return quantities;
  };

  app.get("/api/manager/summary", async c => {
    requireRole(c.get("role"),"manager");
    const summary = await db.transaction(async () => {
      const { inventory,current:costs,before:oldCosts } = await quoteCosts(db);
      const sales = await db.prepare<[],number>("SELECT number FROM sales ORDER BY number").pluck().all();
      const live = await db.prepare("SELECT COUNT(*) orderCount,COALESCE(SUM(total),0) revenue,COALESCE(SUM(total-cost),0) contribution FROM sales").get();
      const batch = await batchFromOrders(db,sales);
      const sold = requirements(batch);
      const received = await receivedQuantities();
      const used = [...sold].map(([supplyId,qty]) => ({ supplyId,qty }));
      return {
        stateVersion: await version(db), live, sales: await Promise.all(sales.map(readSale)),
        historicalOrders: (await db.prepare<[],string>("SELECT data FROM historical_orders ORDER BY id").pluck().all()).map(value => JSON.parse(value)),
        inventory: inventory.sort((a,b) => Number(b.onHand<b.minimum)-Number(a.onHand<a.minimum)).map(supply => {
          const perBatch = sold.get(supply.id);
          return {
            ...supply, reconciled: supply.opening - (perBatch ?? 0) + (received.get(supply.id) ?? 0) === supply.onHand,
            batchCoverage: perBatch ? Math.floor(supply.onHand / perBatch) : null,
          };
        }),
        suppliers, margins: products.map(product => ({
          id: product.id, name: product.name, price: product.price, currentCost: recipeCost(product.recipe,costs), previousCost: recipeCost(product.recipe,oldCosts),
        })),
        productsSold: await db.prepare("SELECT productId,SUM(qty) qty FROM sale_lines GROUP BY productId ORDER BY productId").all(),
        batchCost: recipeCost(used,costs), previousBatchCost: recipeCost(used,oldCosts),
        packagingCost: (sold.get("INS-13") ?? 0) * (costs.get("INS-13") ?? 0),
      };
    })();
    return c.json(summary);
  });

  app.post("/api/pricing/scenarios", async c => {
    requireRole(c.get("role"),"manager");
    return c.json(contract.pricingResult.parse(await pricingScenarios(db,contract.pricingRequest.parse(await json(c.req)))));
  });

  app.get("/api/quotes", async c => {
    requireRole(c.get("role"),"manager");
    return c.json(await quoteHistory(c.req.query("supplyId")));
  });
  app.post("/api/quotes", async c => {
    requireRole(c.get("role"),"manager");
    const quote = contract.quoteRequest.parse(await json(c.req));
    const supply = (await stock(db)).find(s => s.id === quote.supplyId);
    if (!supply || supply.supplierId !== quote.supplierId) return validation("Supplier does not carry this supply");
    const units = { "Bs/kg": ["g",1000], "Bs/g": ["g",1], "Bs/L": ["ml",1000], "Bs/ml": ["ml",1], "Bs/unid": ["unid",1] } as const;
    const quotedUnit = quote.unit;
    let unitCost: number;
    if (isLocalQuoteUnit(quotedUnit)) {
      if (supply.unit !== "g") return validation("Quote unit does not match the supply");
      if (!quote.conversionConfirmed) return validation("Confirm the local unit conversion");
      unitCost = normalizeLocalQuote(quote.price,quotedUnit);
    } else {
      const [unit,divisor] = units[quotedUnit];
      if (supply.unit !== unit) return validation("Quote unit does not match the supply");
      unitCost = normalizeQuote(quote.price,divisor);
    }
    if (unitCost > 100_000_000) return validation("Quote exceeds supported range");
    const id = randomUUID();
    const stateVersion = await db.transaction(async () => {
      await db.prepare("INSERT INTO quotes (id,supplyId,supplierId,price,unit,unitCost,effectiveAt,source,rawText) VALUES (?,?,?,?,?,?,?,?,?)").run(id,quote.supplyId,quote.supplierId,quote.price,quote.unit,unitCost,quote.effectiveAt,quote.source,quote.rawText ?? null);
      return bumpVersion(db);
    }).immediate();
    await emit("quote.applied",id);
    return c.json({ ...quote,id,unitCost,stateVersion },201);
  });

  app.get("/api/inventory/:id/ledger", async c => {
    requireRole(c.get("role"),"manager");
    return c.json(await db.transaction(async () => {
      const supply = (await stock(db)).find(s => s.id === c.req.param("id")) ?? notFound("Supply not found");
      const movements = await db.prepare<[string], { delta:number; kind:string; refId:string }>("SELECT * FROM stock_movements WHERE supplyId=? ORDER BY id").all(supply.id);
      let balance = supply.opening;
      const history = (await db.prepare<[],string>("SELECT data FROM historical_waste ORDER BY id").pluck().all()).map(value => JSON.parse(value)).filter(row => row.supplyId === supply.id);
      const rows = await Promise.all(movements.map(async row => ({
        ...row,balanceAfter: balance += row.delta,
        breakdown: row.kind === "sale" ? (await batchFromOrders(db,[Number(row.refId)])).flatMap(line => {
          const qty = requirements([{...line,qty:1}]).get(supply.id);
          return qty ? [{productId:line.productId,name:products.find(product => product.id === line.productId)!.name,portions:line.qty,qtyPerPortion:qty}] : [];
        }) : [],
      })));
      // Rebuild the balance from the sale and receipt documents, so a duplicated or missing movement fails the check.
      const numbers = await db.prepare<[], number>("SELECT number FROM sales ORDER BY number").pluck().all();
      const sold = requirements(await batchFromOrders(db,numbers)).get(supply.id) ?? 0;
      const received = (await receivedQuantities()).get(supply.id) ?? 0;
      const reconciled = balance === supply.onHand && supply.opening - sold + received === supply.onHand;
      return { supply,opening:supply.opening,movements:rows,onHand:supply.onHand,reconciled,historicalWaste:history };
    })());
  });

  const parsePlan = async (input: unknown) => {
    if (input && typeof input === "object" && "orderNumbers" in input) {
      const { orderNumbers,...constraints } = contract.orderBatchRequest.parse(input);
      return { ...constraints,batch:await batchFromOrders(db,orderNumbers) };
    }
    return contract.purchaseRequest.parse(input);
  };
  app.post("/api/purchase-plans/calculate", async c => {
    requireRole(c.get("role"),"manager");
    const input = await json(c.req);
    return c.json(await db.transaction(async () => calculatePurchase(db,await parsePlan(input)))());
  });

  type Plan = contract.PurchaseResult;
  type Proposal = { id:string; stateVersion:number; method:contract.SavedProposal["method"]; data:string; approvedAt:string|null; approvedBy:string|null };
  type ProposalData = { input?:contract.SavedProposal["input"]; constraints:Parameters<typeof calculatePurchase>[1]; result:Plan; previousResult?:Plan };
  const reviewedPlan = async (id: string) => await db.prepare<[string], Proposal>("SELECT * FROM purchase_proposals WHERE id=?").get(id)
    ?? notFound("Proposal not found");
  const itemization = (plan: Plan) => JSON.stringify([plan.total,plan.feasible,plan.requirements.filter(line => line.toBuy).map(
    ({ supplyId,toBuy,unitCost,lineCost,supplierId }) => [supplyId,toBuy,unitCost,lineCost,supplierId],
  )]);
  const proposalStatus = async (proposal: Proposal) => await db.prepare("SELECT 1 FROM purchase_receipts WHERE proposalId=?").get(proposal.id) ? "received" : proposal.approvedAt ? "approved" : "draft";
  app.get("/api/purchase-proposals", async c => {
    requireRole(c.get("role"),"manager");
    return c.json(await db.transaction(async () => {
      const order = db.dialect === "postgres" ? "createdAt DESC,id DESC" : "rowid DESC";
      const proposals = await db.prepare<[], Proposal>(`SELECT * FROM purchase_proposals ORDER BY ${order}`).all();
      return Promise.all(proposals.map(async proposal => {
        const { input,constraints,result,previousResult } = JSON.parse(proposal.data) as ProposalData;
        const status = await proposalStatus(proposal);
        return { id:proposal.id,input:input ?? constraints,result,method:proposal.method,
          status:status === "draft" && previousResult ? "stale" : status,
          previousResult:status === "draft" ? previousResult : undefined };
      }));
    })());
  });
  app.post("/api/purchase-proposals", async c => {
    requireRole(c.get("role"),"manager");
    const { input, inputVersion, method } = contract.proposalRequest.parse(await json(c.req));
    const id = randomUUID();
    const result = await db.transaction(async () => {
      if (await version(db) !== inputVersion) throw new ApiError(409,"STALE_INPUTS","Stock or quotes changed. Recalculate.");
      const constraints = await parsePlan(input);
      const result = await calculatePurchase(db,constraints);
      if (!result.feasible) return validation("The purchase must fit the budget and have active quotes");
      await db.prepare("INSERT INTO purchase_proposals (id,stateVersion,method,data) VALUES (?,?,?,?)").run(id,inputVersion,method,JSON.stringify({input,constraints,result}));
      return result;
    }).immediate();
    await emit("proposal.updated",id);
    return c.json({id,result,method,status:"draft"},201);
  });
  app.post("/api/purchase-proposals/:id/approve", async c => {
    const role = c.get("role");
    requireRole(role,"manager");
    const { inputVersion } = contract.approveRequest.parse(await json(c.req));
    const id = c.req.param("id");
    const outcome = await db.transaction(async () => {
      const proposal = await reviewedPlan(id);
      if (proposal.approvedAt) return { id,status:await proposalStatus(proposal),approvedAt:proposal.approvedAt,approvedBy:proposal.approvedBy };
      const { input,constraints,result } = JSON.parse(proposal.data) as ProposalData;
      const current = await calculatePurchase(db,constraints);
      // A version bump alone (an unrelated sale or quote) keeps the approval valid when the purchase itself is unchanged.
      if (itemization(current) !== itemization(result)) {
        await db.prepare("UPDATE purchase_proposals SET stateVersion=?,data=? WHERE id=?").run(current.inputVersion,JSON.stringify({input,constraints,result:current,previousResult:result}),id);
        return { stale:current };
      }
      if (inputVersion !== proposal.stateVersion && inputVersion !== current.inputVersion) throw new ApiError(409,"STALE_INPUTS","Review the latest numbers before approving",{ result });
      if (!result.feasible) return validation("The purchase must fit the budget and have active quotes");
      const approvedAt = new Date().toISOString();
      await db.prepare("UPDATE purchase_proposals SET approvedAt=?,approvedBy=? WHERE id=?").run(approvedAt,role,id);
      return { id,status:"approved",approvedAt,approvedBy:role };
    }).immediate();
    if ("stale" in outcome) {
      await emit("proposal.updated",id);
      throw new ApiError(409,"STALE_INPUTS","Stock or quotes changed. Review the new numbers and approve again.",{ result:outcome.stale });
    }
    await emit("proposal.updated",id);
    return c.json(outcome);
  });
  const dispatches = async (proposalId: string) => contract.dispatchResponse.parse({
    sent:await db.prepare("SELECT supplierId,sentAt FROM supplier_dispatches WHERE proposalId=? ORDER BY supplierId").all(proposalId),
  });
  app.get("/api/purchase-proposals/:id/supplier-dispatches", async c => {
    requireRole(c.get("role"),"manager");
    const id = c.req.param("id");
    await reviewedPlan(id);
    return c.json(await dispatches(id));
  });
  app.post("/api/purchase-proposals/:id/supplier-dispatches", async c => {
    requireRole(c.get("role"),"manager");
    const id = c.req.param("id");
    const { supplierId,sent } = contract.dispatchRequest.parse(await json(c.req));
    const result = await db.transaction(async () => {
      const proposal = await reviewedPlan(id);
      if (await proposalStatus(proposal) !== "approved") throw new ApiError(409,"INVALID_TRANSITION","Only approved purchases can be marked as sent");
      const { result } = JSON.parse(proposal.data) as ProposalData;
      if (!result.requirements.some(line => line.toBuy > 0 && line.supplierId === supplierId)) return validation("Supplier is not part of this proposal");
      if (sent) await db.prepare(`INSERT INTO supplier_dispatches (proposalId,supplierId,sentAt) VALUES (?,?,?)
        ON CONFLICT (proposalId,supplierId) DO NOTHING`).run(id,supplierId,new Date().toISOString());
      else await db.prepare("DELETE FROM supplier_dispatches WHERE proposalId=? AND supplierId=?").run(id,supplierId);
      return dispatches(id);
    }).immediate();
    await emit("proposal.updated",id);
    return c.json(result);
  });
  app.post("/api/purchase-proposals/:id/receive", async c => {
    requireRole(c.get("role"),"manager");
    const { idempotencyKey, lines } = contract.receiveRequest.parse(await json(c.req));
    const id = c.req.param("id");
    const received = await db.transaction(async () => {
      const proposal = await reviewedPlan(id);
      const existing = await db.prepare<[string], { proposalId:string; idempotencyKey:string; lines:string; at:string }>("SELECT * FROM purchase_receipts WHERE proposalId=?").get(id);
      if (existing) {
        if (existing.idempotencyKey !== idempotencyKey) throw new ApiError(409,"INVALID_TRANSITION","This proposal was already received");
        return { id,at:existing.at,lines:JSON.parse(existing.lines),created:false };
      }
      if (await db.prepare("SELECT 1 FROM purchase_receipts WHERE idempotencyKey=?").get(idempotencyKey)) throw new ApiError(409,"IDEMPOTENCY_KEY_REUSED","The key belongs to another receipt");
      if (!proposal.approvedAt) throw new ApiError(409,"INVALID_TRANSITION","Approve the proposal before receipt");
      const { result } = JSON.parse(proposal.data) as { result:Plan };
      const ordered = new Set(result.requirements.filter(line => line.toBuy).map(line => line.supplyId));
      if (new Set(lines.map(line => line.supplyId)).size !== lines.length || lines.some(line => !ordered.has(line.supplyId))) {
        return validation("Receive each ordered supply at most once");
      }
      const at = new Date().toISOString();
      await db.prepare("INSERT INTO purchase_receipts VALUES (?,?,?,?)").run(id,idempotencyKey,JSON.stringify(lines),at);
      for (const line of lines.filter(line => line.qtyReceived)) {
        await db.prepare("INSERT INTO stock_movements (supplyId,delta,kind,refType,refId,actorRole,at) VALUES (?,?,'receipt','proposal',?,'manager',?)").run(line.supplyId,line.qtyReceived,id,at);
      }
      await bumpVersion(db);
      return { id,at,lines,created:true };
    }).immediate();
    if (received.created) await emit("stock.changed",id);
    return c.json(received,received.created ? 201 : 200);
  });

  const assist = createAssistant(db,provider);
  app.post("/api/assistant/messages", async c => {
    requireRole(c.get("role"),"manager");
    return c.json(await assist(await json(c.req), getCookie(c,"locotos")!));
  });
  app.get("/api/connectivity", async c => {
    requireRole(c.get("role"),"manager");
    // Read from logged model calls instead of probing, so the indicator itself never sends traffic to a provider.
    const last = (name:string) => db.prepare<[string], string>("SELECT outcome FROM ai_runs WHERE provider=? ORDER BY id DESC LIMIT 1").pluck().get(name);
    const status = async (name:string) => { const outcome = await last(name); return outcome === undefined ? "unknown" : outcome === "provider_error" ? "unreachable" : "reachable"; };
    return c.json({ providers:configuredProviders().filter(name => name === "openai" || name === "ollama"), cloud:await status("openai"), local:await status("ollama") });
  });
  const capture = createQuoteCapture(db,provider);
  app.post("/api/quote-capture", async c => {
    requireRole(c.get("role"),"manager");
    const length = Number(c.req.header("content-length"));
    if (length > 4_050_000) return validation("Image is too large");
    return c.json(await capture(await json(c.req)));
  });
  return app;
}
