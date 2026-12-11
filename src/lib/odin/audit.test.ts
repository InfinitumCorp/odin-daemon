import assert from "node:assert/strict";
import test from "node:test";
import { verifyAuditChain, type AuditInput } from "./audit.ts";
import { auditTrail, recordAudit, resetAuditMemory } from "./audit.server.ts";

const COMMANDER = { role: "commander" as const, subject: "cid_cmd_audit" };

function input(n: number): AuditInput {
  return {
    exercise: "hearth",
    subject: COMMANDER.subject,
    role: "commander",
    action: "approve",
    outcome: "accepted",
    tick: n,
    detail: `engagement ${n}`,
    at: new Date(Date.UTC(2026, 11, 3, 0, 0, n)).toISOString(),
  };
}

test("concurrent appends to one exercise still form one contiguous chain", async () => {
  resetAuditMemory();
  // Fire many appends at once, as a burst of commands from one isolate would.
  await Promise.all(Array.from({ length: 25 }, (_, n) => recordAudit(input(n))));
  const trail = await auditTrail("hearth", COMMANDER);
  assert.equal(trail.length, 25);
  assert.deepEqual(
    trail.map((entry) => entry.seq),
    Array.from({ length: 25 }, (_, i) => i + 1),
  );
  assert.equal(await verifyAuditChain(trail), true);
});

test("a refused append is recorded in the same chain as accepted ones", async () => {
  resetAuditMemory();
  await Promise.all([
    recordAudit(input(1)),
    recordAudit({ ...input(2), outcome: "denied", subject: null, role: "observer" }),
    recordAudit(input(3)),
  ]);
  const trail = await auditTrail("hearth", COMMANDER);
  assert.deepEqual(
    trail.map((entry) => entry.outcome),
    ["accepted", "denied", "accepted"],
  );
  assert.equal(await verifyAuditChain(trail), true);
});

test("only a unique violation on the chain counts as a seq collision", async () => {
  const { isChainCollision } = await import("./audit.server.ts");
  assert.equal(isChainCollision({ code: "23505" }), true);
  assert.equal(
    isChainCollision(new Error('duplicate key value violates unique constraint "odin_audit_chain_unique"')),
    true,
  );
  assert.equal(isChainCollision({ code: "08006" }), false);
  assert.equal(isChainCollision(new Error("connection reset")), false);
  assert.equal(isChainCollision(null), false);
});
