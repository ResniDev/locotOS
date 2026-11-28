import { useEffect, useState } from "react";
import type { TicketStatus } from "../shared/contract.js";
import { useI18n } from "./src/i18n/index.js";
import { ticketTiming } from "./src/i18n/ticket-timing.js";

type Station = "kitchen" | "bar";

type TicketReadiness = {
  station: Station;
  status: TicketStatus;
  readyAt?: string | null;
};

export type TimedSale = {
  at: string;
  tickets: TicketReadiness[];
};

// Demo thresholds from issue #19, pending timing data from a real shift.
const warningAfterSeconds = 8 * 60;
const lateAfterSeconds = 12 * 60;

function secondsBetween(start: number, end: number) {
  return Math.max(0, Math.floor((end - start) / 1_000));
}

function formatDuration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function useElapsedSince(start: string, end?: string | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end) return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(clock);
  }, [end, start]);
  return secondsBetween(Date.parse(start), end ? Date.parse(end) : now);
}

export function TicketAge({ pendingAt, readyAt }: { pendingAt: string; readyAt?: string | null }) {
  const { language } = useI18n();
  const seconds = useElapsedSince(pendingAt, readyAt);
  const urgency = seconds >= lateAfterSeconds ? "late" : seconds >= warningAfterSeconds ? "warning" : "";
  return <span className={`ticket-age ${urgency}`}>{ticketTiming[language].elapsed(formatDuration(seconds))}</span>;
}

export function HandoffNotice({ readyStation, readyAt }: { readyStation: Station; readyAt: string }) {
  const { language } = useI18n();
  const seconds = useElapsedSince(readyAt);
  const copy = ticketTiming[language];
  return <span className="handoff-notice">{(readyStation === "kitchen" ? copy.kitchenReady : copy.barReady)(formatDuration(seconds))}</span>;
}

export function SaleHandoff({ sale }: { sale: TimedSale }) {
  if (sale.tickets.length !== 2) return null;
  const ready = sale.tickets.find(ticket => ticket.status === "ready");
  return ready?.readyAt && sale.tickets.some(ticket => ticket.status !== "ready")
    ? <HandoffNotice readyStation={ready.station} readyAt={ready.readyAt}/>
    : null;
}

export function SaleTiming({ sale }: { sale: TimedSale }) {
  const { language } = useI18n();
  const readyTimes = sale.tickets.flatMap(ticket =>
    ticket.status === "ready" && ticket.readyAt ? [Date.parse(ticket.readyAt)] : []);
  if (!readyTimes.length || readyTimes.length !== sale.tickets.length) return <SaleHandoff sale={sale}/>;
  const completedAt = Math.max(...readyTimes);
  const copy = ticketTiming[language];
  const timeToReady = formatDuration(secondsBetween(Date.parse(sale.at), completedAt));
  const gap = formatDuration(secondsBetween(Math.min(...readyTimes), completedAt));
  return <small className="sale-timing">
    {copy.timeToReady(timeToReady)}{readyTimes.length > 1 && ` · ${copy.handoffGap(gap)}`}
  </small>;
}
