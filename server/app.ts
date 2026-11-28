import { randomUUID, createHash } from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import * as contract from "../shared/contract.js";
import { normalizeQuote } from "../shared/money.js";
import { products, suppliers } from "../shared/seed.js";
import { openDatabase, bumpVersion, stock, version, type Db } from "./db.js";
import { batchFromOrders, calculatePurchase, requirements } from "./purchase.js";

import { createQuoteCapture } from "./ai/quotes.js";
import { createAssistant, type ProviderResult } from "./ai/assistant.js";

export const demoPins = { cashier: "1001", kitchen: "1002", bar: "1003", manager: "1004" };
type Code = z.infer<typeof contract.errorEnvelope>["error"]["code"];

class ApiError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 503, public code: Code, message: string, public details?: unknown) {
    super(message);
  }
}

export function createApp(db: Db = openDatabase(), provider?: (prompt: string, context: unknown) => Promise<ProviderResult>) {
  const app = new Hono<{ Variables: { role: contract.Role } }>();
  const sessions = new Map<string, contract.Role>();
  const listeners = new Set<(event: z.infer<typeof contract.event>) => void>();
  const emit = (type: z.infer<typeof contract.event>["type"], refId: string) => {
    const event = { type, refId, stateVersion: version(db) };
    for (const listen of listeners) listen(event);
  };
  const requireRole = (role: contract.Role, ...allowed: contract.Role[]) => {
    if (!allowed.includes(role)) throw new ApiError(403, "FORBIDDEN_ROLE", "This session cannot perform this action");
  };
  const notFound = (message: string): never => { throw new ApiError(404,"NOT_FOUND",message); };
  const validation = (message: string, details?: unknown): never => { throw new ApiError(400,"VALIDATION",message,details); };
  const json = async (request: { json: () => Promise<unknown> }) => {
    try { return await request.json(); } catch { return validation("Expected a JSON body"); }
  };
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message, details: error.details } },error.status);
    if (error instanceof z.ZodError) return c.json({ error: { code: "VALIDATION", message: "Invalid input", details: error.issues } },400);
    if (error instanceof RangeError) return c.json({ error: { code: "VALIDATION", message: error.message } },400);
    console.error(error);
    return c.json({ error: { code: "INTERNAL", message: "Unexpected server error" } },500);
  });

  app.post("/api/session", async c => {
    const { role, pin } = contract.signIn.parse(await json(c.req));
    if (demoPins[role] !== pin) throw new ApiError(401,"UNAUTHENTICATED","Incorrect demo PIN");
    sessions.delete(getCookie(c, "locotos") ?? "");
    const session = randomUUID();
    sessions.set(session,role);
    setCookie(c,"locotos",session,{ httpOnly:true, sameSite:"Strict", path:"/" });
    return c.json({ role });
  });
  app.use("/api/*", async (c,next) => {
    const role = sessions.get(getCookie(c,"locotos") ?? "");
    if (!role) throw new ApiError(401,"UNAUTHENTICATED","Sign in to continue");
    c.set("role",role);
    await next();
  });
  app.get("/api/session", c => c.json({ role: c.get("role") }));
  app.get("/api/menu", c => c.json({ products }));

  const readSale = (number: number) => {
    const sale = db.prepare("SELECT number,mode,tableNumber AS 'table',total,cost,stateVersion,at,CASE WHEN EXISTS(SELECT 1 FROM tickets WHERE saleNumber=sales.number AND status!='ready') THEN 'open' ELSE 'ready' END AS status FROM sales WHERE number=?").get(number);
    return {
      ...(sale as object),
      lines: db.prepare("SELECT productId,qty,price,cost FROM sale_lines WHERE saleNumber=? ORDER BY id").all(number),
      tickets: db.prepare("SELECT id,station,status FROM tickets WHERE saleNumber=? ORDER BY id").all(number),
    };
  };

  app.post("/api/sales", async c => {
    requireRole(c.get("role"),"cashier");
    const sale = contract.saleRequest.parse(await json(c.req));
    const { idempotencyKey, ...payload } = sale;
    const requestHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const accepted = db.transaction(() => {
      const existing = db.prepare<[string], { number: number; requestHash: string }>("SELECT number,requestHash FROM sales WHERE idempotencyKey=?").get(idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409,"IDEMPOTENCY_KEY_REUSED","The key belongs to another order");
        return { number: existing.number, created: false };
      }
      const inventory = new Map(stock(db).map(s => [s.id,s]));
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
      const number = Number(db.prepare("INSERT INTO sales (idempotencyKey,requestHash,mode,tableNumber,total,cost,stateVersion,at) VALUES (?,?,?,?,?,?,?,?)")
        .run(idempotencyKey,requestHash,sale.mode,sale.table ?? null,total,cost,bumpVersion(db),at).lastInsertRowid);
      for (const line of lines) db.prepare("INSERT INTO sale_lines (saleNumber,productId,qty,price,cost) VALUES (?,?,?,?,?)").run(number,line.productId,line.qty,line.price,line.cost);
      for (const station of new Set(lines.map(line => line.station))) db.prepare("INSERT INTO tickets (saleNumber,station,status,at) VALUES (?,?,'pending',?)").run(number,station,at);
      for (const [id,qty] of needed) db.prepare("INSERT INTO stock_movements (supplyId,delta,kind,refType,refId,actorRole,at) VALUES (?,?,'sale','sale',?,'cashier',?)").run(id,-qty,String(number),at);
      return { number, created: true };
    }).immediate();
    if (accepted.created) emit("sale.accepted",String(accepted.number));
    return c.json(contract.saleResponse.parse(readSale(accepted.number)),accepted.created ? 201 : 200);
  });
  app.get("/api/sales/by-key/:key", c => {
    requireRole(c.get("role"),"cashier");
    const row = db.prepare<[string], number>("SELECT number FROM sales WHERE idempotencyKey=?").pluck().get(c.req.param("key"));
    return c.json(contract.saleResponse.parse(readSale(row ?? notFound("Order not found"))));
  });
  app.get("/api/tickets", c => {
    const station = contract.station.parse(c.req.query("station"));
    requireRole(c.get("role"),"kitchen","bar","manager");
    if (c.get("role") !== "manager" && c.get("role") !== station) throw new ApiError(403,"FORBIDDEN_STATION","Choose your station");
    return c.json(db.prepare<[string], { id:number; saleNumber:number; station:string; status:string }>("SELECT * FROM tickets WHERE station=? ORDER BY id").all(station)
      .map(ticket => ({ ...ticket, lines: db.prepare("SELECT sl.qty,p.name FROM sale_lines sl JOIN products p ON p.id=sl.productId WHERE sl.saleNumber=? AND p.station=?").all(ticket.saleNumber,station) })));
  });
  app.post("/api/tickets/:id/transition", async c => {
    const role = c.get("role");
    requireRole(role,"kitchen","bar");
    const { status } = contract.transitionRequest.parse(await json(c.req));
    const id = Number(c.req.param("id"));
    db.transaction(() => {
      const ticket = db.prepare<[number], { station: string; status: string }>("SELECT station,status FROM tickets WHERE id=?").get(id) ?? notFound("Ticket not found");
      if (ticket.station !== role) throw new ApiError(403,"FORBIDDEN_STATION","Ticket belongs to another station");
      if ((ticket.status === "pending" ? "in_preparation" : ticket.status === "in_preparation" ? "ready" : null) !== status) {
        throw new ApiError(409,"INVALID_TRANSITION","Advance the ticket one step");
      }
      db.prepare("UPDATE tickets SET status=?,at=? WHERE id=?").run(status,new Date().toISOString(),id);
    }).immediate();
    emit("ticket.updated",String(id));
    return c.json({ id,status });
  });
  app.get("/api/events", c => streamSSE(c, async stream => {
    const listen = (event: z.infer<typeof contract.event>) => {
      void stream.writeSSE({ data: JSON.stringify(event) }).catch(() => stream.abort());
    };
    listeners.add(listen);
    try {
      await stream.writeSSE({ event: "connected", data: String(version(db)) });
      while (!stream.aborted && !stream.closed) {
        await stream.sleep(15000);
        if (!stream.aborted && !stream.closed) await stream.writeSSE({ event: "heartbeat", data: String(version(db)) });
      }
    } finally {
      listeners.delete(listen);
    }
  }));

  const quoteHistory = (supplyId?: string) => supplyId
    ? db.prepare("SELECT * FROM quotes WHERE supplyId=? ORDER BY effectiveAt DESC,rowid DESC").all(supplyId)
    : db.prepare("SELECT * FROM quotes ORDER BY effectiveAt DESC,rowid DESC").all();

  app.get("/api/manager/summary", c => {
    requireRole(c.get("role"),"manager");
    const summary = db.transaction(() => {
      const inventory = stock(db);
      const costs = new Map(inventory.map(s => [s.id,s.unitCost ?? 0]));
      const latest = db.prepare<[], { id: string; supplyId: string; unitCost: number }>("SELECT q.id,q.supplyId,q.unitCost FROM quotes q WHERE q.source!='seed' AND q.rowid=(SELECT rowid FROM quotes WHERE supplyId=q.supplyId AND (source='seed' OR effectiveAt<=date('now','-4 hours')) ORDER BY effectiveAt DESC,rowid DESC LIMIT 1) ORDER BY q.rowid DESC LIMIT 1").get();
      const previous = latest && db.prepare<[string,string], { unitCost: number }>("SELECT unitCost FROM quotes WHERE supplyId=? AND rowid!=(SELECT rowid FROM quotes WHERE id=?) AND (source='seed' OR effectiveAt<=date('now','-4 hours')) ORDER BY effectiveAt DESC,rowid DESC LIMIT 1").get(latest.supplyId,latest.id);
      const oldCosts = new Map(costs);
      if (latest && previous) oldCosts.set(latest.supplyId,previous.unitCost);
      const recipeCost = (recipe: { supplyId:string; qty:number }[], values: Map<string,number>) =>
        recipe.reduce((sum,line) => sum + line.qty * values.get(line.supplyId)!,0);
      const sales = db.prepare<[],number>("SELECT number FROM sales ORDER BY number").pluck().all();
      const live = db.prepare("SELECT COUNT(*) orderCount,COALESCE(SUM(total),0) revenue,COALESCE(SUM(total-cost),0) contribution FROM sales").get();
      const batch = batchFromOrders(db,sales);
      const used = [...requirements(batch)].map(([supplyId,qty]) => ({ supplyId,qty }));
      return {
        stateVersion: version(db), live, sales: sales.map(readSale),
        historicalOrders: db.prepare<[],string>("SELECT data FROM historical_orders ORDER BY id").pluck().all().map(value => JSON.parse(value)),
        inventory: inventory.sort((a,b) => Number(b.onHand<b.minimum)-Number(a.onHand<a.minimum)),
        batchCoverage: used.length ? Math.min(...used.map(line => Math.floor(inventory.find(s => s.id === line.supplyId)!.onHand / line.qty))) : null,
        suppliers, margins: products.map(product => ({
          id: product.id, name: product.name, price: product.price, currentCost: recipeCost(product.recipe,costs), previousCost: recipeCost(product.recipe,oldCosts),
        })),
        productsSold: db.prepare("SELECT productId,SUM(qty) qty FROM sale_lines GROUP BY productId").all(),
        batchCost: recipeCost(used,costs), previousBatchCost: recipeCost(used,oldCosts),
        packagingCost: (requirements(batch).get("INS-13") ?? 0) * (costs.get("INS-13") ?? 0),
      };
    })();
    return c.json(summary);
  });

  app.get("/api/quotes", c => {
    requireRole(c.get("role"),"manager");
    return c.json(quoteHistory(c.req.query("supplyId")));
  });
  app.post("/api/quotes", async c => {
    requireRole(c.get("role"),"manager");
    const quote = contract.quoteRequest.parse(await json(c.req));
    const supply = stock(db).find(s => s.id === quote.supplyId);
    if (!supply || supply.supplierId !== quote.supplierId) return validation("Supplier does not carry this supply");
    const units = { "Bs/kg": ["g",1000], "Bs/g": ["g",1], "Bs/L": ["ml",1000], "Bs/ml": ["ml",1], "Bs/unid": ["unid",1] } as const;
    const [unit,divisor] = units[quote.unit];
    if (supply.unit !== unit) return validation("Quote unit does not match the supply");
    const unitCost = normalizeQuote(quote.price,divisor);
    if (unitCost > 100_000_000) return validation("Quote exceeds supported range");
    const id = randomUUID();
    const stateVersion = db.transaction(() => {
      db.prepare("INSERT INTO quotes VALUES (?,?,?,?,?,?,?,?,?)").run(id,quote.supplyId,quote.supplierId,quote.price,quote.unit,unitCost,quote.effectiveAt,quote.source,quote.rawText ?? null);
      return bumpVersion(db);
    }).immediate();
    emit("quote.applied",id);
    return c.json({ ...quote,id,unitCost,stateVersion },201);
  });

  app.get("/api/inventory/:id/ledger", c => {
    requireRole(c.get("role"),"manager");
    return c.json(db.transaction(() => {
      const supply = stock(db).find(s => s.id === c.req.param("id")) ?? notFound("Supply not found");
      const movements = db.prepare<[string], { delta:number; kind:string; refId:string }>("SELECT * FROM stock_movements WHERE supplyId=? ORDER BY id").all(supply.id);
      let balance = supply.opening;
      const history = db.prepare<[],string>("SELECT data FROM historical_waste ORDER BY id").pluck().all().map(value => JSON.parse(value)).filter(row => row.supplyId === supply.id);
      const rows = movements.map(row => ({
        ...row,balanceAfter: balance += row.delta,
        breakdown: row.kind === "sale" ? batchFromOrders(db,[Number(row.refId)]).flatMap(line => {
          const qty = requirements([{...line,qty:1}]).get(supply.id);
          return qty ? [{productId:line.productId,name:products.find(product => product.id === line.productId)!.name,portions:line.qty,qtyPerPortion:qty}] : [];
        }) : [],
      }));
      return { supply,opening:supply.opening,movements:rows,onHand:supply.onHand,reconciled:balance === supply.onHand,historicalWaste:history };
    })());
  });

  const parsePlan = (input: unknown) => {
    if (input && typeof input === "object" && "orderNumbers" in input) {
      const { orderNumbers,...constraints } = contract.orderBatchRequest.parse(input);
      return { ...constraints,batch:batchFromOrders(db,orderNumbers) };
    }
    return contract.purchaseRequest.parse(input);
  };
  app.post("/api/purchase-plans/calculate", async c => {
    requireRole(c.get("role"),"manager");
    const input = await json(c.req);
    return c.json(db.transaction(() => calculatePurchase(db,parsePlan(input)))());
  });

  type Plan = ReturnType<typeof calculatePurchase>;
  const reviewedPlan = (id: string) => db.prepare<[string], { id:string; stateVersion:number; data:string; approvedAt:string|null }>("SELECT * FROM purchase_proposals WHERE id=?").get(id)
    ?? notFound("Proposal not found");
  app.post("/api/purchase-proposals", async c => {
    requireRole(c.get("role"),"manager");
    const { input, inputVersion } = contract.proposalRequest.parse(await json(c.req));
    const id = randomUUID();
    const result = db.transaction(() => {
      if (version(db) !== inputVersion) throw new ApiError(409,"STALE_INPUTS","Stock or quotes changed. Recalculate.");
      const constraints = parsePlan(input);
      const result = calculatePurchase(db,constraints);
      if (!result.feasible) return validation("The purchase must fit the budget and have active quotes");
      db.prepare("INSERT INTO purchase_proposals VALUES (?,?,?,NULL)").run(id,inputVersion,JSON.stringify({constraints,result}));
      return result;
    }).immediate();
    emit("proposal.updated",id);
    return c.json({id,result,status:"pending"},201);
  });
  app.post("/api/purchase-proposals/:id/approve", c => {
    requireRole(c.get("role"),"manager");
    const id = c.req.param("id");
    const result = db.transaction(() => {
      const proposal = reviewedPlan(id);
      if (proposal.approvedAt) return { id,approvedAt:proposal.approvedAt };
      const { constraints,result } = JSON.parse(proposal.data);
      if (proposal.stateVersion !== version(db) || JSON.stringify(calculatePurchase(db,constraints)) !== JSON.stringify(result)) {
        throw new ApiError(409,"STALE_INPUTS","Stock or quotes changed. Recalculate.");
      }
      const approvedAt = new Date().toISOString();
      db.prepare("UPDATE purchase_proposals SET approvedAt=? WHERE id=?").run(approvedAt,id);
      return { id,approvedAt };
    }).immediate();
    emit("proposal.updated",id);
    return c.json(result);
  });
  app.post("/api/purchase-proposals/:id/receive", c => {
    requireRole(c.get("role"),"manager");
    const id = c.req.param("id");
    const received = db.transaction(() => {
      const proposal = reviewedPlan(id);
      const existing = db.prepare<[string],string>("SELECT at FROM purchase_receipts WHERE proposalId=?").pluck().get(id);
      if (existing) return { id,at:existing,created:false };
      if (!proposal.approvedAt) throw new ApiError(409,"INVALID_TRANSITION","Approve the proposal before receipt");
      const { result } = JSON.parse(proposal.data) as { result:Plan };
      const at = new Date().toISOString();
      db.prepare("INSERT INTO purchase_receipts VALUES (?,?)").run(id,at);
      for (const line of result.requirements.filter(line => line.toBuy)) {
        db.prepare("INSERT INTO stock_movements (supplyId,delta,kind,refType,refId,actorRole,at) VALUES (?,?,'receipt','proposal',?,'manager',?)").run(line.supplyId,line.toBuy,id,at);
      }
      bumpVersion(db);
      return { id,at,created:true };
    }).immediate();
    if (received.created) emit("stock.changed",id);
    return c.json(received,received.created ? 201 : 200);
  });

  const assist = createAssistant(db,provider);
  app.post("/api/assistant/messages", async c => {
    requireRole(c.get("role"),"manager");
    return c.json(await assist(await json(c.req), getCookie(c,"locotos")!));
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
