import { mkdir, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { Pool, types } from "pg";
import lockfile from "proper-lockfile";
import { Store, type Query } from "./store.js";

const migrationDirectory = new URL("../supabase/migrations/", import.meta.url);
const seedPath = new URL("../supabase/seed.sql", import.meta.url);
const access = "set local search_path = locotos, pg_catalog";
const lockWrites = "select version from locotos.app_state where id = 1 for update";

// The HTTP contract uses camelCase while Postgres uses snake_case. SQL here is
// authored in the server, and values always go through driver parameters.
const sqlTokens = /'(?:[^']|'')*'|"(?:[^"]|"")*"|[?]|\b[a-z][a-z0-9]*[A-Z]\w*\b/g;
function postgresQuery(sql: string) {
  let position = 0;
  return sql.replace(sqlTokens, token => {
    if (token.startsWith("'") || token.startsWith('"')) return token;
    return token === "?" ? `$${++position}` : token.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase());
  });
}

function exactInteger(value: string | bigint) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError("Database integer exceeds the API's safe integer range");
  return number;
}

const textParsers = new Map<number, (value: string) => unknown>([
  [20, exactInteger], [1700, exactInteger],
  [1082, value => value], [1184, value => new Date(value).toISOString()],
  [114, value => value], [3802, value => value],
]);
const pgTypes: typeof types = {
  ...types,
  getTypeParser: ((id: number, format?: "text" | "binary") =>
    format !== "binary" && textParsers.has(id) ? textParsers.get(id)! : types.getTypeParser(id, format)) as typeof types.getTypeParser,
};

function normalizeRows(rows: Record<string, unknown>[]) {
  return rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
    typeof value === "bigint" ? exactInteger(value) : value,
  ])));
}

export async function openEmbeddedPostgres(path: string, reset = false) {
  const directory = resolve(path);
  await mkdir(directory, { recursive:true });
  const unlock = await lockfile.lock(directory, { stale:30_000,update:5_000 });
  let db: PGlite;
  try {
    db = await PGlite.create(directory, { parsers:Object.fromEntries(textParsers) });
  } catch (error) {
    await unlock();
    throw error;
  }
  const close = async () => {
    try { await db.close(); }
    finally { await unlock(); }
  };
  try {
    await db.transaction(async tx => {
      await tx.exec(`
        create schema if not exists locotos_meta;
        create table if not exists locotos_meta.migrations (name text primary key);
        do $$ begin
          if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
          if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
          if not exists (select from pg_roles where rolname = 'service_role') then create role service_role; end if;
        end $$;
      `);
      const migrations = (await readdir(migrationDirectory)).filter(name => name.endsWith(".sql")).sort();
      for (const name of migrations) {
        const applied = await tx.query("select 1 from locotos_meta.migrations where name = $1", [name]);
        if (applied.rows.length) continue;
        await tx.exec(await readFile(new URL(name, migrationDirectory), "utf8"));
        await tx.query("insert into locotos_meta.migrations values ($1)", [name]);
      }
      await tx.exec(await readFile(seedPath, "utf8"));
      if (reset) {
        await tx.exec(`
          truncate locotos.purchase_receipts, locotos.supplier_dispatches, locotos.purchase_proposals, locotos.ai_runs,
            locotos.stock_movements, locotos.tickets, locotos.sale_lines, locotos.sales,
            locotos.demo_sessions restart identity;
          delete from locotos.quotes where source <> 'seed';
          update locotos.app_state set version = 0 where id = 1;
        `);
      }
    });
    const transaction = <T>(work: (query: Query) => Promise<T>, write: boolean) => db.transaction(async tx => {
      await tx.exec(`set local role locotos_server; ${access}`);
      if (write) await tx.query(lockWrites);
      return work(async (sql, params) => normalizeRows((await tx.query<Record<string, unknown>>(postgresQuery(sql), params)).rows));
    });
    const store = new Store("postgres", (sql, params, write) => transaction(query => query(sql, params, write), write), transaction);
    await store.prepare("SELECT version FROM app_state WHERE id=1").get();
    let closing: Promise<void> | undefined;
    return { store, close: () => closing ??= close() };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function openSupabasePostgres(connectionString: string) {
  const endpoint = new URL(connectionString);
  if (!["postgres:","postgresql:"].includes(endpoint.protocol)) throw new Error("LOCOTOS_DATABASE_URL must be a Postgres connection URI.");
  const local = ["localhost","127.0.0.1","[::1]"].includes(endpoint.hostname);
  const sslMode = endpoint.searchParams.get("sslmode");
  if (!local && sslMode && sslMode !== "verify-full") throw new Error("Hosted Postgres requires sslmode=verify-full.");
  const pool = new Pool({
    connectionString, types: pgTypes, max:5, connectionTimeoutMillis:5000,
    ssl:local ? undefined : { rejectUnauthorized:true },
  });
  pool.on("error", () => console.error("An idle locotOS database connection closed unexpectedly."));
  const transaction = async <T>(work: (query: Query) => Promise<T>, write: boolean) => {
    const client = await pool.connect();
    try {
      await client.query(write ? "begin" : "begin isolation level repeatable read read only");
      await client.query(access);
      if (write) await client.query(lockWrites);
      const result = await work(async (sql, params) => normalizeRows((await client.query(postgresQuery(sql), params)).rows));
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };
  try {
    const permission = await pool.query(`
      select pg_has_role(current_user, 'locotos_server', 'USAGE') and not (rolsuper or rolbypassrls)
        and not pg_has_role(current_user, (select nspowner from pg_namespace where nspname = 'locotos'), 'USAGE') as allowed
      from pg_roles where rolname = current_user
    `);
    if (!permission.rows[0]?.allowed) throw new Error("Use a dedicated login that inherits locotos_server.");
    const store = new Store("postgres", (sql, params, write) => transaction(query => query(sql, params, write), write), transaction);
    if (!await store.prepare("SELECT version FROM app_state WHERE id=1").get()) throw new Error("Apply the locotOS opening seed.");
    return { store, close: () => pool.end() };
  } catch (error) {
    await pool.end();
    throw error;
  }
}
