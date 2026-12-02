import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { adminAddresses, isAdmin } from "../auth/cid.server.ts";
import { handleDaemonRequest } from "./http.server.ts";
import type { CidProfile } from "../auth/cid.server.ts";

const FOUNDER = "founder@infinitum.example";

test("admins come only from env: INFINITUM_ADMIN_EMAILS plus ODIN_ADMINS", () => {
  assert.equal(adminAddresses({}).size, 0, "no env, no admins");
  assert.equal(isAdmin({ cid: "cid:w", email: FOUNDER }, adminAddresses({})), false);
  const admins = adminAddresses({
    INFINITUM_ADMIN_EMAILS: ` ${FOUNDER.toUpperCase()} , not-an-address, a@b@c`,
    ODIN_ADMINS: "Ops@Infinitum.example",
  });
  assert.deepEqual([...admins].sort(), [FOUNDER, "ops@infinitum.example"]);
  assert.equal(isAdmin({ cid: "cid:w", email: "Founder@Infinitum.Example" }, admins), true);
  assert.equal(isAdmin({ cid: "cid:w", username: FOUNDER.toUpperCase() }, admins), true);
  assert.equal(isAdmin({ cid: FOUNDER }, admins), true);
  assert.equal(isAdmin({ cid: "cid:ops", email: "ops@infinitum.example" }, admins), true);
  assert.equal(isAdmin({ cid: "cid:x", email: `${FOUNDER}.evil.example` }, admins), false);
  assert.equal(isAdmin({ cid: "cid:ada", email: "ada@example.com" }, admins), false);
  assert.equal(isAdmin(null, admins), false);
});

test("no admin identity is hard-coded in the source", () => {
  const src = readFileSync(new URL("../auth/cid.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /FOREVER_ADMIN\s*=|"[^"\s]+@[^"\s]+\.[a-z]+"/i);
});

test("over HTTP: an env-listed admin may act as commander; an ordinary person may not", async () => {
  const people: Record<string, CidProfile> = {
    "t-founder": { cid: "cid:founder", username: "founder", email: "Founder@Infinitum.example" },
    "t-ada": { cid: "cid:fa-ada", username: "ada", email: "ada@example.com" },
  };
  const verify = async (token: string) => people[token] ?? null;
  const env = { INFINITUM_ADMIN_EMAILS: FOUNDER };
  const call = (path: string, token: string | null, body: object) =>
    handleDaemonRequest(
      new Request(`http://127.0.0.1/api/odin/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      }),
      path,
      { verifyCid: verify, env },
    );
  const resetBody = { role: "observer", scenario: "hearth", seed: 42 };
  const denied = await call("reset", null, resetBody);
  assert.equal(denied.status, 403, "no token, declared observer, cannot reset");
  const stranger = await call("reset", "t-ada", resetBody);
  assert.equal(stranger.status, 403, "a normal person cannot reset");
  const bad = await call("reset", "bad-token", resetBody);
  assert.equal(bad.status, 403, "an invalid token does not elevate");
  const ok = await call("reset", "t-founder", resetBody);
  assert.equal(ok.status, 200);
  const payload = (await ok.json()) as { ok: boolean; role: string; exercise: string };
  assert.equal(payload.ok, true);
  assert.equal(payload.role, "commander");
  assert.equal(payload.exercise, "hearth");
  const step = await call("step", "t-founder", {
    role: "observer",
    exercise: "hearth",
    steps: 1,
    commands: [{ type: "roe", roe: "HOLD" }],
  });
  assert.equal(step.status, 200);
  const observerStep = await call("step", "t-ada", {
    role: "observer",
    exercise: "hearth",
    steps: 1,
    commands: [{ type: "roe", roe: "HOLD" }],
  });
  assert.equal(observerStep.status, 403);
  // The same person with no admin env is an ordinary person.
  const plain = await handleDaemonRequest(
    new Request("http://127.0.0.1/api/odin/reset", {
      method: "POST",
      headers: { authorization: "Bearer t-founder", "content-type": "application/json" },
      body: JSON.stringify(resetBody),
    }),
    "reset",
    { verifyCid: verify, env: {} },
  );
  assert.equal(plain.status, 403);
});
