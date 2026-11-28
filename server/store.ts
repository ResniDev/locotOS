import { AsyncLocalStorage } from "node:async_hooks";
import type { Db as Sqlite } from "./db.js";

type Params = (string | number | null)[];
type Row = Record<string, unknown>;
export type Query = (sql: string, params: Params, write: boolean) => Promise<Row[]>;
type Transaction = <T>(work: (query: Query) => Promise<T>, write: boolean) => Promise<T>;

export class Store {
  private scope = new AsyncLocalStorage<Query>();

  constructor(readonly dialect: "sqlite" | "postgres", private execute: Query, private begin: Transaction) {}

  prepare<P extends Params = Params, T = Row>(sql: string) {
    const query = (params: P, write = false) => (this.scope.getStore() ?? this.execute)(sql, params, write);
    const all = async (...params: P) => await query(params) as T[];
    return {
      all,
      get: async (...params: P) => (await all(...params))[0] as T | undefined,
      pluck: () => ({
        all: async (...params: P) => (await query(params)).map(row => Object.values(row)[0] as T),
        get: async (...params: P) => Object.values((await query(params))[0] ?? {})[0] as T | undefined,
      }),
      run: async (...params: P) => { await query(params, true); },
    };
  }

  transaction<T, P extends unknown[]>(work: (...params: P) => Promise<T>) {
    const run = (write: boolean, params: P) => this.scope.getStore()
      ? work(...params)
      : this.begin(query => this.scope.run(query, () => work(...params)), write);
    return Object.assign((...params: P) => run(false, params), {
      immediate: (...params: P) => run(true, params),
    });
  }
}

export function sqliteStore(db: Sqlite) {
  let pending: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>) => {
    const current = pending.then(work);
    pending = current.catch(() => {});
    return current;
  };
  const direct: Query = async (sql, params, write) => {
    const statement = db.prepare<Params, Row>(sql);
    if (write) { statement.run(...params); return []; }
    return statement.all(...params);
  };
  return new Store("sqlite", (sql, params, write) => serialize(() => direct(sql, params, write)), (work, write) => serialize(async () => {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = await work(direct);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }));
}
