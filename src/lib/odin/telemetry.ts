/**
 * Operational telemetry for the ODIN° DAEMON backend: the API version, one
 * structured line per refusal or failure, and per-isolate request counters.
 *
 * Nothing here records who a caller is beyond the role it was granted. No
 * Cumulus ID subject, token, address or request body reaches a log line, and
 * `EventFields` has no field for any of them. Counters live in one isolate, like
 * the rate limiter, so they describe what this isolate served, not the whole
 * deployment.
 */
import type { Role } from "./types.ts";

/** Version of the HTTP contract. Bump it on any breaking change to a response shape. */
export const API_VERSION = 1;

export type EventName = "request_refused" | "rate_limited" | "save_refused" | "request_failed";

/** Only fixed, non-identifying fields. A subject or token has no place here. */
export interface EventFields {
  requestClass?: string;
  status?: number;
  role?: Role;
}

export type EventSink = (line: string) => void;

const defaultSink: EventSink = (line) => console.log(line);
let sink: EventSink = defaultSink;

/** Test seam: capture event lines. Pass null to restore console output. */
export function setEventSink(next: EventSink | null): void {
  sink = next ?? defaultSink;
}

/** One JSON object per line, so the Worker log can be filtered by `event`. */
export function formatEvent(event: EventName, fields: EventFields, at: Date): string {
  return JSON.stringify({
    ts: at.toISOString(),
    service: "odin-daemon",
    apiVersion: API_VERSION,
    event,
    ...fields,
  });
}

export function logEvent(event: EventName, fields: EventFields, at: Date = new Date()): void {
  sink(formatEvent(event, fields, at));
}

export interface MetricsSnapshot {
  apiVersion: number;
  startedAt: string;
  requests: number;
  byClass: Record<string, number>;
  byStatus: Record<string, number>;
}

interface Counters {
  startedAt: Date;
  requests: number;
  byClass: Map<string, number>;
  byStatus: Map<number, number>;
}

function fresh(now: Date): Counters {
  return { startedAt: now, requests: 0, byClass: new Map(), byStatus: new Map() };
}

let counters: Counters = fresh(new Date());

/** Count one answered request. Keys are the fixed request classes and HTTP status codes. */
export function recordRequest(requestClass: string, status: number): void {
  counters.requests += 1;
  counters.byClass.set(requestClass, (counters.byClass.get(requestClass) ?? 0) + 1);
  counters.byStatus.set(status, (counters.byStatus.get(status) ?? 0) + 1);
}

export function metricsSnapshot(): MetricsSnapshot {
  return {
    apiVersion: API_VERSION,
    startedAt: counters.startedAt.toISOString(),
    requests: counters.requests,
    byClass: Object.fromEntries(counters.byClass),
    byStatus: Object.fromEntries([...counters.byStatus].map(([s, n]) => [String(s), n])),
  };
}

/** Test seam: start the counters from zero. */
export function resetMetrics(now: Date = new Date()): void {
  counters = fresh(now);
}
