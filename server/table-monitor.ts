import { z } from "zod";

export const monitorSource = z.enum(["live", "demo"]);
const tableId = z.string().trim().min(1).max(40);
const occupancy = z.enum(["unknown", "empty", "occupied"]);
export const observationRequest = z.strictObject({
  source: monitorSource,
  publisherId: z.string().trim().min(1).max(80).optional(),
  observations: z.array(z.strictObject({ id: tableId, state: occupancy })).min(1).max(20)
    .refine(rows => new Set(rows.map(row => row.id)).size === rows.length, "Submit one observation per table"),
});
export const confirmationRequest = z.strictObject({ source: monitorSource, id: tableId, stateSince: z.iso.datetime() });

type Source = z.infer<typeof monitorSource>;
type State = z.infer<typeof occupancy>;
type Table = {
  id: string;
  state: State;
  stateSince: number | null;
  observedAt: number | null;
  staffConfirmedAt: number | null;
  candidate: { state: State; since: number } | null;
};

const debounceMs = 2_000;
const staleMs = 8_000;
const reminderDelayMs = { live: 90_000, demo: 8_000 };
const iso = (time: number | null) => time === null ? null : new Date(time).toISOString();
const sourceState = () => ({ tables: new Map<string, Table>(), writer: null as { session: string; observedAt: number } | null });

export function salesTableNumber(id: string) {
  const match = /^(?:mesa-)?(\d+)$/i.exec(id);
  const number = Number(match?.[1]);
  return number >= 1 && number <= 20 ? number : undefined;
}

function transition(table: Table, state: State, since: number) {
  if (state !== table.state) {
    table.state = state;
    table.stateSince = since;
    table.staffConfirmedAt = null;
  }
  table.candidate = null;
}

function expire(table: Table, now: number) {
  if (table.observedAt !== null && now - table.observedAt >= staleMs) {
    transition(table, "unknown", table.observedAt + staleMs);
  }
}

export function createTableMonitor(now = Date.now) {
  const sources = { live: sourceState(), demo: sourceState() };

  return {
    observe({ source, observations }: z.infer<typeof observationRequest>, session: string) {
      const current = now();
      const feed = sources[source];
      if (feed.writer && feed.writer.session !== session && current - feed.writer.observedAt < staleMs) return false;
      feed.writer = { session, observedAt: current };
      const active = new Set(observations.map(({ id }) => id));
      for (const id of feed.tables.keys()) {
        if (!active.has(id)) feed.tables.delete(id);
      }
      for (const { id, state } of observations) {
        const table: Table = feed.tables.get(id) ?? {
          id, state: "unknown", stateSince: null, observedAt: null, staffConfirmedAt: null, candidate: null,
        };
        expire(table, current);
        table.observedAt = current;
        if (state === "unknown" || state === table.state) {
          transition(table, state, current);
        } else if (table.candidate?.state !== state) {
          table.candidate = { state, since: current };
        } else if (current - table.candidate.since >= debounceMs) {
          transition(table, state, table.candidate.since);
        }
        feed.tables.set(id, table);
      }
      return true;
    },
    confirm({ source, id, stateSince }: z.infer<typeof confirmationRequest>) {
      const table = sources[source].tables.get(id);
      if (!table) return "missing";
      const current = now();
      expire(table, current);
      if (table.state !== "occupied" || iso(table.stateSince) !== stateSince) return "changed";
      table.staffConfirmedAt ??= current;
      return "confirmed";
    },
    snapshot(source: Source) {
      const current = now();
      const tables = [...sources[source].tables.values()].map(table => {
        expire(table, current);
        const { id, state, stateSince, observedAt, staffConfirmedAt } = table;
        const dueAt = state === "occupied" && stateSince !== null && staffConfirmedAt === null
          ? stateSince + reminderDelayMs[source] : null;
        const reminderDue = dueAt !== null && current >= dueAt;
        return {
          id, state, stateSince: iso(stateSince), observedAt: iso(observedAt), staffConfirmedAt: iso(staffConfirmedAt),
          reminderDue, reminderSince: reminderDue ? iso(dueAt) : null,
        };
      });
      return { source, tables };
    },
  };
}
