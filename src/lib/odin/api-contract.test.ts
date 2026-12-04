import assert from "node:assert/strict";
import test from "node:test";
import { apiContract, CONTRACT_ROUTES } from "./api-contract.ts";
import { MAX_COMMANDS_PER_REQUEST } from "./commands.ts";
import { AUDIT_MEMORY_LIMIT } from "./audit.ts";
import { RATE_RULES } from "./rate-limit.ts";
import { KNOWN_EXERCISES } from "./exercise.ts";
import { API_VERSION } from "./telemetry.ts";

test("the contract reports the version and limits the server enforces", () => {
  const c = apiContract();
  assert.equal(c.service, "odin-daemon");
  assert.equal(c.apiVersion, API_VERSION);
  assert.equal(c.limits.maxBodyBytes, 16 * 1024);
  assert.equal(c.limits.maxCommandsPerRequest, MAX_COMMANDS_PER_REQUEST);
  assert.equal(c.limits.maxAuditWindow, AUDIT_MEMORY_LIMIT);
  assert.deepEqual(c.limits.rateLimitsPerMinute, {
    read: RATE_RULES.read.limit,
    audit: RATE_RULES.audit.limit,
    write: RATE_RULES.write.limit,
  });
  assert.deepEqual([...c.exercises], [...KNOWN_EXERCISES]);
});

test("every route in the contract is one the server answers", () => {
  const paths = CONTRACT_ROUTES.map((r) => `${r.method} ${r.path}`);
  assert.equal(new Set(paths).size, paths.length, "no duplicate routes");
  for (const route of CONTRACT_ROUTES) {
    assert.match(route.path, /^\/api\/odin\/[a-z]+$/);
    assert.ok(route.summary.length > 0);
  }
  assert.ok(paths.includes("GET /api/odin/contract"));
});

test("the contract holds no identity, token or secret field", () => {
  const text = JSON.stringify(apiContract()).toLowerCase();
  for (const word of ["subject", "token", "secret", "password", "database_url", "cid_"]) {
    assert.equal(text.includes(word), false, `contract must not mention ${word}`);
  }
});
