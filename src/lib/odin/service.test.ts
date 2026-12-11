import assert from "node:assert/strict";
import test from "node:test";
import { resetAuditMemory, auditTrail } from "./audit.server.ts";
import { AUDIT_MEMORY_LIMIT, verifyAuditChain } from "./audit.ts";
import {
  picture,
  resetExercise,
  setWorldWriterForTest,
  stepExercise,
  type Actor,
} from "./service.server.ts";

const COMMANDER: Actor = { role: "commander", subject: "test-commander" };
const OBSERVER: Actor = { role: "observer", subject: null };
const ANALYST: Actor = { role: "analyst", subject: "test-analyst" };

test("the server keeps the picture across steps", async () => {
  await resetExercise("gallery", 9, COMMANDER);
  const first = await stepExercise("gallery", OBSERVER, 1, []);
  const second = await stepExercise("gallery", ANALYST, 2, []);
  assert.equal(second.tick, first.tick + 2);
  const joined = await picture("gallery");
  assert.equal(joined.tick, second.tick);
  assert.equal(joined.record, second.record);
});

test("an observer cannot approve a shot", async () => {
  const world = await resetExercise("harbor", 4, COMMANDER);
  await assert.rejects(
    () => stepExercise("harbor", OBSERVER, 1, [{ type: "approve", engagementId: "nope" }]),
    /Commander clearance/,
  );
  const still = await picture("harbor");
  assert.equal(still.tick, world.tick);
});

test("an analyst cannot change ROE or launch", async () => {
  await resetExercise("hearth", 5, COMMANDER);
  for (const command of [
    { type: "roe", roe: "TIGHT" } as const,
    { type: "launch", assetId: "x" } as const,
    { type: "adopt", coaId: "shadow" } as const,
  ]) {
    await assert.rejects(
      () => stepExercise("hearth", ANALYST, 1, [command]),
      /Commander clearance/,
    );
  }
});

test("an observer cannot reset the exercise", async () => {
  await assert.rejects(() => resetExercise("hearth", 77, OBSERVER), /Commander clearance/);
});

test("a refused gated command leaves an audit entry and changes nothing", async () => {
  resetAuditMemory();
  await resetExercise("gallery", 12, COMMANDER);
  const before = await picture("gallery");
  await assert.rejects(() =>
    stepExercise("gallery", { role: "observer", subject: null }, 1, [
      { type: "roe", roe: "TIGHT" },
    ]),
  );
  const after = await picture("gallery");
  assert.equal(after.tick, before.tick);
  assert.equal(after.roe, before.roe);
  const trail = await auditTrail("gallery", COMMANDER);
  const denied = trail.filter((e) => e.outcome === "denied");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].action, "roe");
  assert.equal(denied[0].role, "observer");
});

test("accepted gated commands are audited with the commander's subject", async () => {
  resetAuditMemory();
  await resetExercise("harbor", 3, COMMANDER);
  await stepExercise("harbor", COMMANDER, 1, [{ type: "roe", roe: "HOLD" }]);
  const trail = await auditTrail("harbor", COMMANDER);
  const accepted = trail.filter((e) => e.outcome === "accepted");
  assert.ok(accepted.some((e) => e.action === "roe" && e.subject === "test-commander"));
  assert.equal(await verifyAuditChain(trail), true);
});

test("the audit trail is commander-only", async () => {
  await assert.rejects(() => auditTrail("hearth", OBSERVER), /Commander clearance/);
  await assert.rejects(() => auditTrail("hearth", ANALYST), /Commander clearance/);
});

test("a tampered audit entry breaks the chain", async () => {
  resetAuditMemory();
  await resetExercise("hearth", 8, COMMANDER);
  await stepExercise("hearth", COMMANDER, 1, [{ type: "roe", roe: "TIGHT" }]);
  await stepExercise("hearth", COMMANDER, 1, [{ type: "roe", roe: "HOLD" }]);
  const trail = await auditTrail("hearth", COMMANDER);
  assert.equal(await verifyAuditChain(trail), true);
  const forged = trail.map((e) => ({ ...e }));
  forged[0].subject = "someone-else";
  assert.equal(await verifyAuditChain(forged), false);
});

test("a command the database refuses changes nothing and is audited as not persisted", async () => {
  const { setWorldWriterForTest, stepExercise, picture } = await import("./service.server.ts");
  const { auditTrail } = await import("./audit.server.ts");
  await resetExercise("harbor", 44, COMMANDER);
  const before = await picture("harbor");
  setWorldWriterForTest(async () => {
    throw new Error("database unavailable");
  });
  try {
    await assert.rejects(
      () => stepExercise("harbor", COMMANDER, 1, [{ type: "roe", roe: "TIGHT" }]),
      /not saved/,
    );
  } finally {
    setWorldWriterForTest(null);
  }
  const after = await picture("harbor");
  assert.equal(after.roe, before.roe);
  assert.equal(after.tick, before.tick);
  const trail = await auditTrail("harbor", COMMANDER);
  const last = trail.at(-1);
  assert.equal(last?.outcome, "denied");
  assert.match(last?.detail ?? "", /^not persisted; cancels accepted seq \d+$/);
  assert.equal(await verifyAuditChain(trail), true);
});

test("a trail longer than the returned window still verifies, and a tampered row in it does not", async () => {
  resetAuditMemory();
  await resetExercise("gallery", 31, COMMANDER);
  for (let i = 0; i < AUDIT_MEMORY_LIMIT + 50; i += 1) {
    await stepExercise("gallery", COMMANDER, 1, [{ type: "roe", roe: i % 2 ? "HOLD" : "TIGHT" }]);
  }
  const trail = await auditTrail("gallery", COMMANDER);
  assert.equal(trail.length, AUDIT_MEMORY_LIMIT);
  assert.ok(trail[0].seq > 1, "the window does not start at the genesis entry");
  assert.equal(await verifyAuditChain(trail), true);
  const forged = trail.map((e) => ({ ...e }));
  forged[5].detail = "changed";
  assert.equal(await verifyAuditChain(forged), false);
});

test("a reset the database refuses leaves the picture as it was and is audited", async () => {
  const { setWorldWriterForTest } = await import("./service.server.ts");
  resetAuditMemory();
  const before = await resetExercise("harbor", 60, COMMANDER);
  setWorldWriterForTest(async () => {
    throw new Error("database unavailable");
  });
  try {
    await assert.rejects(() => resetExercise("harbor", 61, COMMANDER), /not saved/);
  } finally {
    setWorldWriterForTest(null);
  }
  assert.deepEqual(await picture("harbor"), before);
  const trail = await auditTrail("harbor", COMMANDER);
  const accepted = trail.filter((e) => e.action === "reset" && e.outcome === "accepted").at(-1);
  const denied = trail.at(-1);
  assert.equal(denied?.action, "reset");
  assert.equal(denied?.outcome, "denied");
  assert.equal(denied?.detail, `seed 61; not persisted; cancels accepted seq ${accepted?.seq}`);
  assert.equal(await verifyAuditChain(trail), true);
});

test("a multi-step request that passes a save mark still saves the picture", async () => {
  const { setWorldWriterForTest } = await import("./service.server.ts");
  await resetExercise("hearth", 91, COMMANDER);
  const saved: number[] = [];
  setWorldWriterForTest(async (_id, world) => {
    saved.push(world.tick);
  });
  try {
    await stepExercise("hearth", OBSERVER, 3, []);
    assert.deepEqual(saved, [], "tick 3 is below the first save mark");
    const jumped = await stepExercise("hearth", OBSERVER, 3, []);
    assert.equal(jumped.tick, 6);
    assert.deepEqual(saved, [6], "the jump from 3 to 6 passes tick 5, so it is saved");
  } finally {
    setWorldWriterForTest(null);
  }
});

test("a command the engine would ignore is audited as denied with its reason, not accepted", async () => {
  resetAuditMemory();
  await resetExercise("harbor", 92, COMMANDER);
  await stepExercise("harbor", COMMANDER, 1, [
    { type: "approve", engagementId: "no-such-shot" },
    { type: "launch", assetId: "no-such-asset" },
    { type: "roe", roe: "HOLD" },
  ]);
  const trail = await auditTrail("harbor", COMMANDER);
  const approve = trail.find((e) => e.action === "approve");
  const launch = trail.find((e) => e.action === "launch");
  const roe = trail.find((e) => e.action === "roe");
  assert.equal(approve?.outcome, "denied");
  assert.equal(approve?.detail, "ignored: no such engagement");
  assert.equal(launch?.outcome, "denied");
  assert.equal(launch?.detail, "ignored: no such asset");
  assert.equal(roe?.outcome, "accepted");
  assert.equal(await verifyAuditChain(trail), true);
});

test("the trail records a reset in the order the picture applies it", async () => {
  resetAuditMemory();
  await resetExercise("hearth", 31, COMMANDER);
  // A slow first save holds the queue, so the HOLD step waits behind it and the
  // reset arrives while that step is still pending. The picture applies the
  // steps, then the reset; the trail must say the same.
  setWorldWriterForTest(() => new Promise((resolve) => setTimeout(resolve, 30)));
  try {
    const first = stepExercise("hearth", COMMANDER, 1, [{ type: "roe", roe: "TIGHT" }]);
    const second = stepExercise("hearth", COMMANDER, 1, [{ type: "roe", roe: "HOLD" }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const reset = resetExercise("hearth", 32, COMMANDER);
    await Promise.all([first, second, reset]);
  } finally {
    setWorldWriterForTest(null);
  }
  const trail = await auditTrail("hearth", COMMANDER);
  const actions = trail.filter((e) => e.action === "roe" || e.action === "reset").map((e) => e.action);
  assert.deepEqual(actions.slice(-3), ["roe", "roe", "reset"]);
  assert.equal(await verifyAuditChain(trail), true);
});

test("each gated command in a refused batch leaves its own denied entry", async () => {
  resetAuditMemory();
  await resetExercise("gallery", 33, COMMANDER);
  await assert.rejects(
    () =>
      stepExercise("gallery", OBSERVER, 1, [
        { type: "approve", engagementId: "e1" },
        { type: "deny", engagementId: "e2" },
        { type: "roe", roe: "TIGHT" },
      ]),
    /Commander clearance/,
  );
  const trail = await auditTrail("gallery", COMMANDER);
  const denied = trail.filter((e) => e.outcome === "denied").map((e) => e.action);
  assert.deepEqual(denied, ["approve", "deny", "roe"]);
});
