import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  API_VERSION,
  formatEvent,
  logEvent,
  metricsSnapshot,
  recordRequest,
  resetMetrics,
  setEventSink,
} from "./telemetry.ts";

const AT = new Date("2026-12-04T12:00:00.000Z");

beforeEach(() => {
  setEventSink(null);
  resetMetrics(AT);
});

test("an event line is one JSON object with the version and the event name", () => {
  const line = formatEvent("rate_limited", { requestClass: "write", status: 429, role: "observer" }, AT);
  assert.equal(line.includes("\n"), false);
  assert.deepEqual(JSON.parse(line), {
    ts: "2026-12-04T12:00:00.000Z",
    service: "odin-daemon",
    apiVersion: API_VERSION,
    event: "rate_limited",
    requestClass: "write",
    status: 429,
    role: "observer",
  });
});

test("an event line never carries a subject, token or address", () => {
  const sent: string[] = [];
  setEventSink((line) => sent.push(line));
  // The type forbids these fields; this checks that nothing is added behind the caller's back.
  logEvent("request_failed", { status: 500, role: "commander" }, AT);
  assert.equal(sent.length, 1);
  const parsed = JSON.parse(sent[0]) as Record<string, unknown>;
  for (const key of ["sub", "subject", "token", "authorization", "ip", "body"]) {
    assert.equal(key in parsed, false, `unexpected field ${key}`);
  }
});

test("the counters total requests by class and by status", () => {
  recordRequest("read", 200);
  recordRequest("read", 200);
  recordRequest("write", 429);
  const snap = metricsSnapshot();
  assert.equal(snap.apiVersion, API_VERSION);
  assert.equal(snap.requests, 3);
  assert.deepEqual(snap.byClass, { read: 2, write: 1 });
  assert.deepEqual(snap.byStatus, { "200": 2, "429": 1 });
  assert.equal(snap.startedAt, AT.toISOString());
});

test("resetting the counters starts them from zero", () => {
  recordRequest("audit", 503);
  resetMetrics(AT);
  const snap = metricsSnapshot();
  assert.equal(snap.requests, 0);
  assert.deepEqual(snap.byClass, {});
  assert.deepEqual(snap.byStatus, {});
});
