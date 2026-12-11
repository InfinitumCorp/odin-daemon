import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { AuthOptions } from "./identity.server.ts";
import { parseSubjectList, type CumulusConfig } from "./identity.ts";
import { handleDaemonRequest } from "./http.server.ts";
import { createRouteLimits, resetIsolateLimits } from "./rate-limit.ts";
import { MAX_COMMANDS_PER_REQUEST } from "./commands.ts";
import { picture, resetExercise } from "./service.server.ts";
import { resetMetrics, setEventSink } from "./telemetry.ts";

const ISSUER = "https://id.cumuluscloud.app";
const AUDIENCE = "odin-daemon";
const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "EdDSA" }] });
const config: CumulusConfig = {
  issuer: ISSUER,
  audience: AUDIENCE,
  commanders: parseSubjectList("cid_cmd_http"),
  analysts: new Set(),
};
const auth: AuthOptions = { config, keys };
/** Limits high enough for a test that writes hundreds of trail entries on purpose. */
const roomy = createRouteLimits({
  read: { limit: 100_000, windowMs: 60_000 },
  audit: { limit: 100_000, windowMs: 60_000 },
  write: { limit: 100_000, windowMs: 60_000 },
});

// Every case shares the isolate limits, so each starts with a clean allowance.
beforeEach(() => resetIsolateLimits());

async function tokenFor(sub: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(pair.privateKey);
}

function post(path: string, body: unknown, token?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`https://odin.test/api/odin/${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const ROE_TIGHT = [{ type: "roe", roe: "TIGHT" }];

test("a role in the body is ignored: anonymous callers stay observers", async () => {
  await resetExercise("hearth", 21, { role: "commander", subject: "setup" });
  const before = await picture("hearth");
  const response = await handleDaemonRequest(
    post("step", { exercise: "hearth", role: "commander", steps: 1, commands: ROE_TIGHT }),
    "step",
    auth,
  );
  assert.equal(response.status, 403);
  const body = (await response.json()) as { ok: boolean; role: string };
  assert.equal(body.ok, false);
  assert.equal(body.role, "observer");
  const after = await picture("hearth");
  assert.equal(after.roe, before.roe);
  assert.equal(after.tick, before.tick);
});

test("a role in the query string is ignored on the picture", async () => {
  const request = new Request("https://odin.test/api/odin/picture?exercise=hearth&role=commander");
  const response = await handleDaemonRequest(request, "picture", auth);
  const body = (await response.json()) as { role: string; signedIn: boolean };
  assert.equal(body.role, "observer");
  assert.equal(body.signedIn, false);
});

test("a verified commander token can issue gated commands", async () => {
  await resetExercise("harbor", 22, { role: "commander", subject: "setup" });
  const token = await tokenFor("cid_cmd_http");
  const response = await handleDaemonRequest(
    post("step", { exercise: "harbor", steps: 1, commands: ROE_TIGHT }, token),
    "step",
    auth,
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    role: string;
    signedIn: boolean;
    world: { roe: string };
  };
  assert.equal(body.role, "commander");
  assert.equal(body.signedIn, true);
  assert.equal(body.world.roe, "TIGHT");
  await resetExercise("harbor", 22, { role: "commander", subject: "setup" });
});

test("a signed-in person who is not on the allowlist cannot reset", async () => {
  const token = await tokenFor("cid_visitor");
  const response = await handleDaemonRequest(
    post("reset", { scenario: "gallery", seed: 5, role: "commander" }, token),
    "reset",
    auth,
  );
  assert.equal(response.status, 403);
  const body = (await response.json()) as { role: string };
  assert.equal(body.role, "observer");
});

test("oversized bodies are refused before parsing", async () => {
  const big = "x".repeat(20 * 1024);
  const request = new Request("https://odin.test/api/odin/step", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ exercise: "hearth", note: big }),
  });
  const response = await handleDaemonRequest(request, "step", auth);
  assert.equal(response.status, 413);
});

test("a body over the cap is refused even without a declared length", async () => {
  const { readCapped } = await import("./http.server.ts");
  const chunk = new TextEncoder().encode("x".repeat(10 * 1024));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(chunk);
      controller.enqueue(chunk);
      controller.close();
    },
  });
  assert.equal(await readCapped(stream, 16 * 1024), null);
  const small = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{}"));
      controller.close();
    },
  });
  assert.equal(
    new TextDecoder().decode((await readCapped(small, 16 * 1024)) ?? new Uint8Array()),
    "{}",
  );
});

test("an oversized chunked command body is refused with 413 and changes nothing", async () => {
  const before = await picture("gallery");
  const huge = JSON.stringify({ exercise: "gallery", steps: 1, pad: "x".repeat(20 * 1024) });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(huge));
      controller.close();
    },
  });
  const request = new Request("https://odin.test/api/odin/step", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  } as RequestInit);
  const response = await handleDaemonRequest(request, "step", auth);
  assert.equal(response.status, 413);
  const after = await picture("gallery");
  assert.equal(after.tick, before.tick);
});

test("GET /audit is commander-only and reports whether the chain verifies", async () => {
  await resetExercise("harbor", 33, { role: "commander", subject: "setup" });
  const denied = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/audit?exercise=harbor"),
    "audit",
    auth,
  );
  assert.equal(denied.status, 403);

  const token = await tokenFor("cid_cmd_http");
  await handleDaemonRequest(
    post("step", { exercise: "harbor", steps: 1, commands: ROE_TIGHT }, token),
    "step",
    auth,
  );
  const allowed = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/audit?exercise=harbor", {
      headers: { authorization: `Bearer ${token}` },
    }),
    "audit",
    auth,
  );
  assert.equal(allowed.status, 200);
  const body = (await allowed.json()) as {
    chainVerified: boolean;
    entries: Array<{ action: string; subject: string | null }>;
  };
  assert.equal(body.chainVerified, true);
  assert.ok(body.entries.some((e) => e.action === "roe" && e.subject === "cid_cmd_http"));
});

test("a body that is not a JSON object is refused with 400 and advances nothing", async () => {
  await resetExercise("gallery", 71, { role: "commander", subject: "setup" });
  const before = await picture("gallery");
  for (const text of ["{not json", "[1,2]", "null", '"step"']) {
    const response = await handleDaemonRequest(
      new Request("https://odin.test/api/odin/step", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: text,
      }),
      "step",
      auth,
    );
    assert.equal(response.status, 400, text);
  }
  const after = await picture("gallery");
  assert.equal(after.tick, before.tick);
});

test("an empty body is an empty object, so a step with no commands still advances the default exercise", async () => {
  await resetExercise("hearth", 72, { role: "commander", subject: "setup" });
  const before = await picture("hearth");
  const response = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/step", { method: "POST" }),
    "step",
    auth,
  );
  assert.equal(response.status, 200);
  const after = await picture("hearth");
  assert.equal(after.tick, before.tick + 1);
});

test("a command the database refuses returns 503 and the picture does not change", async () => {
  const { setWorldWriterForTest } = await import("./service.server.ts");
  await resetExercise("hearth", 81, { role: "commander", subject: "setup" });
  const before = await picture("hearth");
  const token = await tokenFor("cid_cmd_http");
  setWorldWriterForTest(async () => {
    throw new Error("database unavailable");
  });
  try {
    const response = await handleDaemonRequest(
      post("step", { exercise: "hearth", steps: 1, commands: ROE_TIGHT }, token),
      "step",
      auth,
    );
    assert.equal(response.status, 503);
    const body = (await response.json()) as { ok: boolean; error: string };
    assert.equal(body.ok, false);
    assert.match(body.error, /not saved/);
  } finally {
    setWorldWriterForTest(null);
  }
  assert.deepEqual(await picture("hearth"), before);
});

test("an audit write the database refuses returns 503 and applies nothing", async () => {
  const { setAuditWriterForTest, resetAuditMemory } = await import("./audit.server.ts");
  resetAuditMemory();
  await resetExercise("hearth", 83, { role: "commander", subject: "setup" });
  const before = await picture("hearth");
  const token = await tokenFor("cid_cmd_http");
  setAuditWriterForTest(async () => {
    throw new Error("audit database unavailable");
  });
  try {
    const response = await handleDaemonRequest(
      post("step", { exercise: "hearth", steps: 1, commands: ROE_TIGHT }, token),
      "step",
      auth,
    );
    assert.equal(response.status, 503);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /not saved/);
  } finally {
    setAuditWriterForTest(null);
  }
  assert.deepEqual(await picture("hearth"), before);
});

test("a request refused part-way cancels its accepted entries and changes nothing", async () => {
  const { setAuditWriterForTest, resetAuditMemory, auditTrail } = await import("./audit.server.ts");
  resetAuditMemory();
  await resetExercise("harbor", 84, { role: "commander", subject: "setup" });
  const before = await picture("harbor");
  const token = await tokenFor("cid_cmd_http");
  let writes = 0;
  setAuditWriterForTest(async () => {
    writes += 1;
    // Second write fails; the cancelling write that follows succeeds.
    if (writes === 2) throw new Error("audit database unavailable");
  });
  try {
    const response = await handleDaemonRequest(
      post(
        "step",
        { exercise: "harbor", steps: 1, commands: [...ROE_TIGHT, { type: "roe", roe: "HOLD" }] },
        token,
      ),
      "step",
      auth,
    );
    assert.equal(response.status, 503);
  } finally {
    setAuditWriterForTest(null);
  }
  assert.deepEqual(await picture("harbor"), before);
  const trail = await auditTrail("harbor", { role: "commander", subject: "cid_cmd_http" });
  const accepted = trail.find((e) => e.outcome === "accepted" && e.action === "roe");
  const cancel = trail.find((e) => e.outcome === "denied" && e.detail.includes("cancels accepted"));
  assert.ok(accepted, "the first command was recorded as accepted");
  assert.ok(cancel, "and then cancelled on the trail");
  assert.match(cancel.detail, new RegExp(`cancels accepted seq ${accepted.seq}`));
});

test("the audit route reports a windowed trail as verified and truncated", async () => {
  const { resetAuditMemory } = await import("./audit.server.ts");
  resetAuditMemory();
  await resetExercise("gallery", 82, { role: "commander", subject: "setup" });
  const token = await tokenFor("cid_cmd_http");
  for (let i = 0; i < 205; i += 1) {
    await handleDaemonRequest(
      post("step", { exercise: "gallery", steps: 1, commands: ROE_TIGHT }, token),
      "step",
      auth,

      roomy,
    );
  }
  const response = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/audit?exercise=gallery", {
      headers: { authorization: `Bearer ${token}` },
    }),
    "audit",
    auth,
  );
  const body = (await response.json()) as {
    chainVerified: boolean;
    truncated: boolean;
    entries: unknown[];
  };
  assert.equal(body.entries.length, 200);
  assert.equal(body.truncated, true);
  assert.equal(body.chainVerified, true);
});

test("the audit route pages back through older windows with no gaps, each one verified", async () => {
  const { resetAuditMemory } = await import("./audit.server.ts");
  resetAuditMemory();
  await resetExercise("harbor", 83, { role: "commander", subject: "setup" });
  const token = await tokenFor("cid_cmd_http");
  for (let i = 0; i < 120; i += 1) {
    await handleDaemonRequest(
      post("step", { exercise: "harbor", steps: 1, commands: ROE_TIGHT }, token),
      "step",
      auth,

      roomy,
    );
  }
  const read = async (query: string) => {
    const response = await handleDaemonRequest(
      new Request(`https://odin.test/api/odin/audit?exercise=harbor&${query}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
      "audit",
      auth,
    );
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const newest = await read("limit=50");
  assert.equal(newest.status, 200);
  assert.equal(newest.body.entries.length, 50);
  assert.equal(newest.body.chainVerified, true);
  assert.equal(newest.body.truncated, true);
  assert.equal(newest.body.nextBefore, newest.body.entries[0].seq);

  const older = await read(`limit=50&before=${newest.body.nextBefore}`);
  assert.equal(older.body.entries.length, 50);
  assert.equal(older.body.chainVerified, true);
  assert.equal(older.body.entries.at(-1).seq, newest.body.nextBefore - 1);
  assert.equal(older.body.nextBefore, older.body.entries[0].seq);

  const seqs = [...older.body.entries, ...newest.body.entries].map((e: { seq: number }) => e.seq);
  for (let i = 1; i < seqs.length; i += 1) assert.equal(seqs[i], seqs[i - 1] + 1);
});

test("the audit route refuses a malformed page with 400 and changes nothing", async () => {
  const token = await tokenFor("cid_cmd_http");
  for (const query of ["before=0", "before=abc", "before=-3", "limit=0", "limit=201", "limit=2.5"]) {
    const response = await handleDaemonRequest(
      new Request(`https://odin.test/api/odin/audit?exercise=harbor&${query}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
      "audit",
      auth,
    );
    assert.equal(response.status, 400, query);
  }
});

test("every response is uncacheable and varies on the token", async () => {
  const response = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/picture?exercise=hearth"),
    "picture",
    auth,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("vary"), "Authorization");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
});

test("an unknown exercise on the picture or audit is refused with 400, not replaced by hearth", async () => {
  const picturePath = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/picture?exercise=hearthh"),
    "picture",
    auth,
  );
  assert.equal(picturePath.status, 400);
  const audit = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/audit?exercise=nope"),
    "audit",
    auth,
  );
  assert.equal(audit.status, 400);
});

test("an unknown exercise on step is refused with 400 and advances nothing", async () => {
  const before = await picture("hearth");
  const response = await handleDaemonRequest(
    post("step", { exercise: "hearthh", steps: 3 }),
    "step",
    auth,
  );
  assert.equal(response.status, 400);
  const after = await picture("hearth");
  assert.equal(after.tick, before.tick);
});

test("a step count sent as text is refused with 400 and advances nothing", async () => {
  const before = await picture("hearth");
  const response = await handleDaemonRequest(
    post("step", { exercise: "hearth", steps: "7" }),
    "step",
    auth,
  );
  assert.equal(response.status, 400);
  const after = await picture("hearth");
  assert.equal(after.tick, before.tick);
});

test("a reset seed sent as text is refused and does not reset to the default seed", async () => {
  await resetExercise("hearth", 41, { role: "commander", subject: "setup" });
  const before = await picture("hearth");
  const token = await tokenFor("cid_cmd_http");
  const response = await handleDaemonRequest(
    post("reset", { scenario: "hearth", seed: "42" }, token),
    "reset",
    auth,
  );
  assert.equal(response.status, 400);
  const after = await picture("hearth");
  assert.equal(after.tick, before.tick);
  assert.equal(after.seed, before.seed);
});

test("a commander reset of an unknown scenario is refused and does not reset hearth", async () => {
  await resetExercise("hearth", 31, { role: "commander", subject: "setup" });
  const before = await picture("hearth");
  const token = await tokenFor("cid_cmd_http");
  const response = await handleDaemonRequest(
    post("reset", { scenario: "hrbor", seed: 9 }, token),
    "reset",
    auth,
  );
  assert.equal(response.status, 400);
  const after = await picture("hearth");
  assert.equal(after.seed, before.seed);
});

test("an absent exercise still means the default hearth exercise", async () => {
  const response = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/picture"),
    "picture",
    auth,
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { exercise: string };
  assert.equal(body.exercise, "hearth");
});

test("a commander batch over the command cap is refused whole, with nothing applied", async () => {
  await resetExercise("gallery", 23, { role: "commander", subject: "setup" });
  const before = await picture("gallery");
  const token = await tokenFor("cid_cmd_http");
  const over = Array.from({ length: MAX_COMMANDS_PER_REQUEST + 1 }, () => ({
    type: "roe",
    roe: "TIGHT",
  }));
  const response = await handleDaemonRequest(
    post("step", { exercise: "gallery", steps: 1, commands: over }, token),
    "step",
    auth,
  );
  assert.equal(response.status, 400);
  const body = (await response.json()) as { ok: boolean; error: string };
  assert.equal(body.ok, false);
  assert.match(body.error, /Nothing was applied or recorded/);
  const after = await picture("gallery");
  assert.equal(after.tick, before.tick);
  assert.equal(after.roe, before.roe);
});

test("a commander batch with a malformed command is refused whole, and its valid part is not applied", async () => {
  await resetExercise("gallery", 29, { role: "commander", subject: "setup" });
  const before = await picture("gallery");
  const token = await tokenFor("cid_cmd_bad");
  const response = await handleDaemonRequest(
    post(
      "step",
      { exercise: "gallery", steps: 1, commands: [{ type: "roe", roe: "TIGHT" }, { type: "roe", roe: "OPEN" }] },
      token,
    ),
    "step",
    auth,
  );
  assert.equal(response.status, 400);
  const body = (await response.json()) as { ok: boolean; error: string };
  assert.equal(body.ok, false);
  assert.match(body.error, /Command 2 is not a known command/);
  const after = await picture("gallery");
  assert.equal(after.tick, before.tick);
  assert.equal(after.roe, before.roe);
});

test("a caller past its write limit gets 429 with Retry-After, before its body is read or applied", async () => {
  const limits = createRouteLimits({
    read: { limit: 100, windowMs: 60_000 },
    audit: { limit: 100, windowMs: 60_000 },
    write: { limit: 2, windowMs: 60_000 },
  });
  const edge = (): Request =>
    new Request("https://odin.test/api/odin/step", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.44" },
      body: JSON.stringify({ exercise: "gallery", steps: 1 }),
    });
  await resetExercise("gallery", 5, { role: "commander", subject: "setup" });
  assert.equal((await handleDaemonRequest(edge(), "step", auth, limits)).status, 200);
  assert.equal((await handleDaemonRequest(edge(), "step", auth, limits)).status, 200);
  const before = await picture("gallery");
  const refused = await handleDaemonRequest(edge(), "step", auth, limits);
  assert.equal(refused.status, 429);
  assert.match(refused.headers.get("retry-after") ?? "", /^[1-9]\d*$/);
  assert.equal(refused.headers.get("cache-control"), "no-store");
  const body = (await refused.json()) as { ok: boolean; error: string };
  assert.equal(body.ok, false);
  assert.match(body.error, /Too many requests/);
  assert.equal((await picture("gallery")).tick, before.tick);
});

test("reads and writes are limited separately, so a picture poll does not use up the write allowance", async () => {
  const limits = createRouteLimits({
    read: { limit: 1, windowMs: 60_000 },
    audit: { limit: 1, windowMs: 60_000 },
    write: { limit: 1, windowMs: 60_000 },
  });
  const from = (method: string, path: string, init: RequestInit = {}) =>
    new Request(`https://odin.test/api/odin/${path}`, {
      ...init,
      method,
      headers: { "cf-connecting-ip": "198.51.100.45", ...(init.headers as object) },
    });
  assert.equal((await handleDaemonRequest(from("GET", "picture?exercise=hearth"), "picture", auth, limits)).status, 200);
  assert.equal((await handleDaemonRequest(from("GET", "picture?exercise=hearth"), "picture", auth, limits)).status, 429);
  assert.equal(
    (await handleDaemonRequest(
      from("POST", "step", { body: JSON.stringify({ exercise: "hearth", steps: 1 }), headers: { "content-type": "application/json" } }),
      "step",
      auth,
      limits,
    )).status,
    200,
  );
});

test("every response carries the API version in its header and its body", async () => {
  const response = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/picture?exercise=hearth"),
    "picture",
    auth,
  );
  assert.equal(response.headers.get("x-odin-api-version"), "1");
  const body = (await response.json()) as { apiVersion: number };
  assert.equal(body.apiVersion, 1);
});

test("the contract is public, versioned and carries no caller identity", async () => {
  const response = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/contract", {
      headers: { authorization: `Bearer ${await tokenFor("cid_cmd_http")}` },
    }),
    "contract",
    auth,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-odin-api-version"), "1");
  const text = await response.text();
  const body = JSON.parse(text) as { ok: boolean; contract: { apiVersion: number; routes: unknown[] } };
  assert.equal(body.ok, true);
  assert.equal(body.contract.apiVersion, 1);
  assert.ok(body.contract.routes.length >= 7);
  assert.equal(text.includes("cid_cmd_http"), false);
});

test("metrics are commander-only and report what this isolate served", async () => {
  resetMetrics();
  const denied = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/metrics"),
    "metrics",
    auth,
  );
  assert.equal(denied.status, 403);
  const ok = await handleDaemonRequest(
    new Request("https://odin.test/api/odin/metrics", {
      headers: { authorization: `Bearer ${await tokenFor("cid_cmd_http")}` },
    }),
    "metrics",
    auth,
  );
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { metrics: { requests: number; byStatus: Record<string, number> } };
  // The refused call is counted; this call is recorded only after it is answered,
  // so the snapshot does not include itself. The counters hold no identity.
  assert.equal(body.metrics.requests, 1);
  assert.equal(body.metrics.byStatus["403"], 1);
  assert.equal(JSON.stringify(body).includes("cid_cmd_http"), false);
});

test("a rate-limited caller is logged as an event with no subject, token or address", async () => {
  const lines: string[] = [];
  setEventSink((line) => lines.push(line));
  try {
    const tight = createRouteLimits({
      read: { limit: 1, windowMs: 60_000 },
      audit: { limit: 1, windowMs: 60_000 },
      write: { limit: 1, windowMs: 60_000 },
    });
    const req = () =>
      new Request("https://odin.test/api/odin/picture?exercise=hearth", {
        headers: { authorization: `Bearer ${""}`, "cf-connecting-ip": "203.0.113.9" },
      });
    await handleDaemonRequest(req(), "picture", auth, tight);
    const second = await handleDaemonRequest(req(), "picture", auth, tight);
    assert.equal(second.status, 429);
    const event = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((e) => e.event === "rate_limited");
    assert.ok(event, "a rate_limited event is logged");
    assert.equal(event.status, 429);
    assert.equal(lines.join("").includes("203.0.113.9"), false);
  } finally {
    setEventSink(null);
  }
});
