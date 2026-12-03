import assert from "node:assert/strict";
import test from "node:test";
import { callerKey, checkRate, createRouteLimits, RateLimiter, UNIDENTIFIED_KEY } from "./rate-limit.ts";

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("a caller within its limit is allowed, and the one past it is refused until the window ends", () => {
  const c = clock();
  const limiter = new RateLimiter({ limit: 3, windowMs: 10_000 }, c.now);
  assert.deepEqual(limiter.take("a"), { allowed: true });
  assert.deepEqual(limiter.take("a"), { allowed: true });
  assert.deepEqual(limiter.take("a"), { allowed: true });
  const refused = limiter.take("a");
  assert.equal(refused.allowed, false);
  if (!refused.allowed) assert.equal(refused.retryAfterSeconds, 10);
  c.advance(4_000);
  const stillRefused = limiter.take("a");
  assert.equal(stillRefused.allowed, false);
  if (!stillRefused.allowed) assert.equal(stillRefused.retryAfterSeconds, 6);
  c.advance(6_000);
  assert.deepEqual(limiter.take("a"), { allowed: true });
});

test("one caller's burst does not use up another caller's allowance", () => {
  const c = clock();
  const limiter = new RateLimiter({ limit: 1, windowMs: 60_000 }, c.now);
  assert.equal(limiter.take("a").allowed, true);
  assert.equal(limiter.take("a").allowed, false);
  assert.equal(limiter.take("b").allowed, true);
});

test("the retry hint is at least one second, even at the last millisecond of a window", () => {
  const c = clock();
  const limiter = new RateLimiter({ limit: 0, windowMs: 1_000 }, c.now);
  c.advance(0);
  const refused = limiter.take("a");
  assert.equal(refused.allowed, false);
  if (!refused.allowed) assert.equal(refused.retryAfterSeconds, 1);
});

test("the number of tracked callers stays bounded, so a flood of addresses cannot grow memory", () => {
  const c = clock();
  const limiter = new RateLimiter({ limit: 5, windowMs: 60_000 }, c.now, 100);
  for (let i = 0; i < 1_000; i += 1) limiter.take(`ip:${i}`);
  assert.ok(limiter.size <= 100, `tracked ${limiter.size}`);
});

test("expired windows are dropped before live ones when the table is full", () => {
  const c = clock();
  const limiter = new RateLimiter({ limit: 5, windowMs: 1_000 }, c.now, 3);
  limiter.take("old-1");
  limiter.take("old-2");
  c.advance(5_000);
  limiter.take("live-1");
  limiter.take("live-2");
  limiter.take("live-3");
  assert.equal(limiter.size, 3);
});

test("callers are keyed by Cumulus ID subject when signed in, else by the edge client address", () => {
  const edge = new Request("https://odin.test/api/odin/picture", {
    headers: { "cf-connecting-ip": "203.0.113.7" },
  });
  assert.equal(callerKey(edge, "cid_abc"), "sub:cid_abc");
  assert.equal(callerKey(edge, null), "ip:203.0.113.7");
  const bare = new Request("https://odin.test/api/odin/picture");
  assert.equal(callerKey(bare, null), UNIDENTIFIED_KEY);
});

test("a reverse proxy's address counts when the edge header is absent, and the edge header wins", () => {
  const proxied = new Request("https://odin.test/api/odin/picture", {
    headers: { "x-real-ip": "192.0.2.10" },
  });
  assert.equal(callerKey(proxied, null), "ip:192.0.2.10");
  const chain = new Request("https://odin.test/api/odin/picture", {
    headers: { "x-forwarded-for": "192.0.2.11, 10.0.0.1" },
  });
  assert.equal(callerKey(chain, null), "ip:192.0.2.11");
  const both = new Request("https://odin.test/api/odin/picture", {
    headers: { "cf-connecting-ip": "203.0.113.7", "x-real-ip": "192.0.2.10" },
  });
  assert.equal(callerKey(both, null), "ip:203.0.113.7");
});

test("requests with no caller address share one bucket, so they cannot together exceed one caller's allowance", () => {
  const limits = createRouteLimits({
    read: { limit: 1, windowMs: 60_000 },
    audit: { limit: 1, windowMs: 60_000 },
    write: { limit: 2, windowMs: 60_000 },
  });
  const bareA = new Request("https://odin.test/api/odin/step", { method: "POST" });
  const bareB = new Request("https://odin.test/api/odin/step", { method: "POST" });
  assert.equal(checkRate(limits, "write", bareA, null).allowed, true);
  assert.equal(checkRate(limits, "write", bareB, null).allowed, true);
  assert.equal(checkRate(limits, "write", bareA, null).allowed, false);
});

test("write, audit and read have separate counters for the same caller", () => {
  const limits = createRouteLimits({
    read: { limit: 1, windowMs: 60_000 },
    audit: { limit: 1, windowMs: 60_000 },
    write: { limit: 1, windowMs: 60_000 },
  });
  const req = new Request("https://odin.test/api/odin/step", {
    method: "POST",
    headers: { "cf-connecting-ip": "198.51.100.9" },
  });
  assert.equal(checkRate(limits, "write", req, null).allowed, true);
  assert.equal(checkRate(limits, "write", req, null).allowed, false);
  assert.equal(checkRate(limits, "read", req, null).allowed, true);
  assert.equal(checkRate(limits, "audit", req, null).allowed, true);
});
