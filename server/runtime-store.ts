import { openDatabase } from "./db.js";
import { sqliteStore } from "./store.js";

export function storageOptions() {
  const url = process.env.LOCOTOS_DATABASE_URL;
  const directory = process.env.LOCOTOS_POSTGRES_DIR ?? (!url && process.argv.includes("--postgres") ? "data/postgres" : undefined);
  if (url && directory) throw new Error("Set either LOCOTOS_DATABASE_URL or LOCOTOS_POSTGRES_DIR.");
  return { url, directory };
}

export async function openRuntimeStore() {
  const { url, directory } = storageOptions();
  if (url || directory) {
    const postgres = await import("./postgres.js");
    return url ? postgres.openSupabasePostgres(url) : postgres.openEmbeddedPostgres(directory!);
  }
  const db = openDatabase();
  return { store: sqliteStore(db), close: async () => { db.close(); } };
}
