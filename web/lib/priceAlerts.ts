// Price Alerts (#165) on the web app's side: what an alert is, as GET /api/alerts answers it, how
// it reads, and the calls that make, change and delete one. The server keeps and checks them
// (server/src/priceAlerts), so they fire with no browser open; the app shows the ones that fired
// as notices on the next visit.
//
// An alert can be on a line Drawing (#166) rather than a price: a trend line, ray, extended line,
// horizontal line or horizontal ray. The server reads the Drawing where it is at every check, so
// moving it moves the alert, and deleting it deletes the alert or keeps it on the price.

import { ApiError, apiGet, apiPost, apiPut } from "./api";
import type { BarInterval } from "./chartState";
import { TOOLS, type Drawing, type DrawingTool } from "./drawings";

export const ALERT_CONDITIONS = ["crossing", "crossing-up", "crossing-down", "greater-than", "less-than"] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

export const ALERT_CONDITION_LABELS: Record<AlertCondition, string> = {
  crossing: "Crossing",
  "crossing-up": "Crossing up",
  "crossing-down": "Crossing down",
  "greater-than": "Greater than",
  "less-than": "Less than",
};

export const ALERT_FIRINGS = ["once", "once-per-bar"] as const;
export type AlertFiring = (typeof ALERT_FIRINGS)[number];
export const ALERT_FIRING_LABELS: Record<AlertFiring, string> = { once: "Once", "once-per-bar": "Once per bar" };

/** The equity Market Sessions a stock alert may watch, in time order. */
export const ALERT_SESSIONS = ["overnight", "early", "core", "late"] as const;
export type AlertSession = (typeof ALERT_SESSIONS)[number];
/** Each session by its name and its hours (ET, ADR-0012). */
export const ALERT_SESSION_LABELS: Record<AlertSession, string> = {
  overnight: "Overnight 21:00–04:00",
  early: "Early 04:00–09:30",
  core: "Core 09:30–16:00",
  late: "Late 16:00–20:00",
};

export type AlertStatus = "active" | "paused" | "triggered";

export const ALERT_NOTE_MAX_LENGTH = 200;

/** What an alert is on, when not its own price: a line Drawing (#166). */
export type AlertTarget = { kind: "drawing"; drawingId: string };

/** What the User sets on an alert, as POST and PUT /api/alerts take it. */
export type PriceAlertInput = {
  symbol: string;
  condition: AlertCondition;
  /** The price level; on a line, where the line was when the alert was last saved (the server's). */
  price: number;
  target?: AlertTarget;
  firing: AlertFiring;
  interval: BarInterval;
  sessions: AlertSession[];
  note: string;
  status: AlertStatus;
};

export type PriceAlert = PriceAlertInput & {
  id: string;
  createdAt: string;
  updatedAt: string;
  triggeredAt: string | null;
  lastFiredAt: string | null;
  /** Whether the symbol is watched at all hours (crypto), whatever its sessions say. */
  allHours: boolean;
  /** On a line: its tool and its level now, or null when the Drawing is gone. */
  line?: { tool: DrawingTool; level: number | null } | null;
};

/** A fired alert, as the app shows it. */
export type AlertNotice = {
  id: number;
  alertId: string;
  symbol: string;
  message: string;
  price: number;
  source: string;
  delayed: boolean;
  firedAt: string;
  seen: boolean;
  deliveries: Record<string, { ok: boolean; error?: string }>;
};

export const PRICE_ALERTS_QUERY_KEY = ["price-alerts"] as const;
export const ALERT_NOTICES_QUERY_KEY = ["price-alert-notices"] as const;
/** How often the app asks for new notices and alerts, besides on focus. */
export const ALERTS_REFRESH_MS = 30_000;

/** A new alert's defaults: crossing the price, once, in `core`. */
export function newAlertInput(symbol: string, price: number, interval: BarInterval): PriceAlertInput {
  return { symbol, condition: "crossing", price: roundAlertPrice(price), firing: "once", interval, sessions: ["core"], note: "", status: "active" };
}

/** The tools an alert can be on: each has one price at each time it reaches. */
export const ALERT_LINE_TOOLS: readonly DrawingTool[] = ["trend", "ray", "extended", "hline", "hray"];

/** Whether a Drawing can carry an alert. */
export const canCarryAlert = (drawing: Pick<Drawing, "tool">): boolean => ALERT_LINE_TOOLS.includes(drawing.tool);

/**
 * A line's price at `atSeconds` (Unix seconds, as a Drawing's points are; the server's takes epoch
 * ms), as the server's checks read it (server/src/priceAlerts/
 * lines.ts): a trend line and an extended line carried on both ways, a ray only from its first
 * point through its second, a horizontal line at every time and a horizontal ray from its point.
 * Null where it has none.
 */
export function lineLevelAt(drawing: Pick<Drawing, "tool" | "points">, atSeconds: number): number | null {
  const [a, b] = drawing.points;
  if (!a) return null;
  if (drawing.tool === "hline") return a.price;
  if (drawing.tool === "hray") return atSeconds >= a.time ? a.price : null;
  if (drawing.tool !== "trend" && drawing.tool !== "extended" && drawing.tool !== "ray") return null;
  if (!b || b.time === a.time) return null;
  if (drawing.tool === "ray" && (atSeconds - a.time) * (b.time - a.time) < 0) return null;
  return a.price + ((b.price - a.price) * (atSeconds - a.time)) / (b.time - a.time);
}

/** A new alert on a line: crossing it, once, in `core`. Its price is the server's to set. */
export function newLineAlertInput(drawing: Drawing, interval: BarInterval, nowSeconds: number = Date.now() / 1000): PriceAlertInput {
  const level = lineLevelAt(drawing, nowSeconds) ?? drawing.points[0].price;
  return { ...newAlertInput(drawing.symbol, level, interval), target: { kind: "drawing", drawingId: drawing.id } };
}

/** The alerts on one Drawing. */
export function alertsOnDrawing(alerts: readonly PriceAlert[] | undefined, drawingId: string): PriceAlert[] {
  return (alerts ?? []).filter((a) => a.target?.drawingId === drawingId);
}

/** A price picked on the chart, cut to the cents from a dollar up and to four significant figures below. */
export function roundAlertPrice(price: number): number {
  if (!Number.isFinite(price)) return price;
  return Math.abs(price) >= 1 ? Math.round(price * 100) / 100 : Number(price.toPrecision(4));
}

/** A price as the alerts show it. */
export function formatAlertPrice(price: number): string {
  if (Math.abs(price) >= 1) return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return String(Number(price.toPrecision(4)));
}

/** What an alert on a line is on, as it reads: "Trend line, now 110.50", or that it's gone. */
export function describeLine(line: PriceAlert["line"]): string {
  if (!line) return "a Drawing that's gone";
  const name = TOOLS[line.tool]?.label ?? "Line";
  return line.level === null ? name : `${name}, now ${formatAlertPrice(line.level)}`;
}

/** How an alert reads in a list: "Crossing up 200.00 · once per bar (5m) · core", or on a line
 * "Crossing up Trend line, now 110.50 · once · core". */
export function describeAlert(
  alert: Pick<PriceAlert, "condition" | "price" | "firing" | "interval" | "sessions" | "allHours" | "target" | "line">
): string {
  const firing = alert.firing === "once" ? "once" : `once per bar (${alert.interval})`;
  const sessions = alert.allHours
    ? "all hours"
    : alert.sessions.length === ALERT_SESSIONS.length
      ? "all sessions"
      : alert.sessions.join(", ");
  const level = alert.target ? describeLine(alert.line) : formatAlertPrice(alert.price);
  return `${ALERT_CONDITION_LABELS[alert.condition]} ${level} · ${firing} · ${sessions}`;
}

/** The input of an existing alert, for PUT. */
export function inputOf(alert: PriceAlert): PriceAlertInput {
  const { symbol, condition, price, firing, interval, sessions, note, status, target } = alert;
  return { symbol, condition, price, firing, interval, sessions, note, status, ...(target ? { target } : {}) };
}

/** Why an alert being edited can't be saved yet, or null. */
export function alertDraftProblem(draft: PriceAlertInput, allHours: boolean): string | null {
  if (!draft.target && (!Number.isFinite(draft.price) || draft.price <= 0)) return "Enter a price above 0.";
  if (!allHours && draft.sessions.length === 0) return "Pick at least one Market Session.";
  if (draft.note.length > ALERT_NOTE_MAX_LENGTH) return `Keep the note to ${ALERT_NOTE_MAX_LENGTH} characters.`;
  return null;
}

/** An alert's draft as it is sent: crypto, watched at all hours, keeps its sessions as they were. */
export function sentInput(draft: PriceAlertInput, allHours: boolean): PriceAlertInput {
  const sessions = allHours && draft.sessions.length === 0 ? ["core" as const] : draft.sessions;
  return { ...draft, sessions, note: draft.note.trim() };
}

/** The active alerts drawn on the chart of a symbol as price lines: active ones only, not paused
 * or triggered, and not those on a Drawing, which is marked instead (activeLineAlerts). */
export function chartAlertLines(alerts: readonly PriceAlert[] | undefined): PriceAlert[] {
  return (alerts ?? []).filter((a) => a.status === "active" && !a.target);
}

/** The Drawings with an active alert on them, which the chart marks. */
export function activeLineAlerts(alerts: readonly PriceAlert[] | undefined): Set<string> {
  return new Set((alerts ?? []).flatMap((a) => (a.status === "active" && a.target ? [a.target.drawingId] : [])));
}

const CHANNEL_NAMES: Record<string, string> = { ntfy: "ntfy", telegram: "Telegram" };

/** How a notice's channels took it: "Sent by ntfy · Telegram failed: chat not found", or "" when
 * it went to none. */
export function describeDeliveries(notice: Pick<AlertNotice, "deliveries">): string {
  const parts = Object.entries(notice.deliveries).map(([channel, d]) => {
    const name = CHANNEL_NAMES[channel] ?? channel;
    return d.ok ? `Sent by ${name}` : `${name} failed${d.error ? `: ${d.error}` : ""}`;
  });
  return parts.join(" · ");
}

/** When a notice fired, as the lists show it: the time today, else the date and time. */
export function noticeTime(firedAt: string, now: Date = new Date()): string {
  const at = new Date(firedAt);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}

// ---- the API ----

export async function fetchAlerts(symbol?: string): Promise<{ alerts: PriceAlert[]; allHours?: boolean }> {
  return apiGet(symbol ? `/api/alerts?symbol=${encodeURIComponent(symbol)}` : "/api/alerts");
}

export async function createAlert(input: PriceAlertInput): Promise<PriceAlert> {
  return (await apiPost<{ alert: PriceAlert }>("/api/alerts", { alert: input })).alert;
}

export async function updateAlert(id: string, input: PriceAlertInput): Promise<PriceAlert> {
  return (await apiPut<{ alert: PriceAlert }>(`/api/alerts/${encodeURIComponent(id)}`, { alert: input })).alert;
}

export async function deleteAlert(id: string): Promise<void> {
  const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
  }
}

export async function fetchNotices(): Promise<{ notices: AlertNotice[]; unseen: number }> {
  return apiGet("/api/alerts/notices");
}

/** Marks the notices seen up to `upTo`, or all of them. */
export async function markNoticesSeen(upTo?: number): Promise<void> {
  const res = await fetch("/api/alerts/notices/seen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(upTo === undefined ? {} : { upTo }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export type ChannelTestResult = { ok: boolean; message: string };

/** Sends a test message to a channel, with any unsaved values: a name left out is the saved one. */
export async function testAlertChannel(channel: "ntfy" | "telegram", values: Record<string, string | null>): Promise<ChannelTestResult> {
  return apiPost(`/api/alerts/channels/${channel}/test`, values);
}
