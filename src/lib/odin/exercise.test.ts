import assert from "node:assert/strict";
import test from "node:test";
import { isKnownExercise, requestedExercise } from "./exercise.ts";
import { parseResetInput, parseStepInput } from "./rpc-input.ts";
import { MAX_COMMANDS_PER_REQUEST } from "./commands.ts";

test("an absent or empty exercise uses the fallback", () => {
  assert.equal(requestedExercise(undefined, "hearth"), "hearth");
  assert.equal(requestedExercise(null, "harbor"), "harbor");
  assert.equal(requestedExercise("", "gallery"), "gallery");
});

test("a known exercise is accepted and anything else is refused, never defaulted", () => {
  assert.equal(requestedExercise("harbor", "hearth"), "harbor");
  assert.equal(requestedExercise("harbour", "hearth"), null);
  assert.equal(requestedExercise("HEARTH", "hearth"), null);
  assert.equal(requestedExercise(["hearth"], "hearth"), null);
  assert.equal(isKnownExercise("gallery"), true);
  assert.equal(isKnownExercise("__proto__"), false);
});

test("a reset with a typo'd exercise is refused, so no default exercise is wiped", () => {
  const typo = parseResetInput({ scenario: "harbour", seed: 3 });
  assert.equal(typo.ok, false);
  const viaExerciseField = parseResetInput({ exercise: "galery" });
  assert.equal(viaExerciseField.ok, false);
});

test("a reset with no exercise still means hearth, with a whole-number seed", () => {
  assert.deepEqual(parseResetInput({}), { ok: true, value: { scenario: "hearth", seed: 1107 } });
  assert.deepEqual(parseResetInput({ scenario: "gallery", seed: 42.9 }), {
    ok: true,
    value: { scenario: "gallery", seed: 42 },
  });
  assert.deepEqual(parseResetInput({ scenario: "harbor", seed: Number.NaN }), {
    ok: true,
    value: { scenario: "harbor", seed: 1107 },
  });
});

test("a step with a typo'd exercise is refused rather than applied to hearth", () => {
  const parsed = parseStepInput({ exercise: "harbr", steps: 2, commands: [] });
  assert.equal(parsed.ok, false);
});

test("step counts are clamped to 1 through 12 and never become NaN", () => {
  const steps = (value: unknown) => {
    const parsed = parseStepInput({ steps: value });
    assert.equal(parsed.ok, true);
    return parsed.ok ? parsed.value.steps : NaN;
  };
  assert.equal(steps(0), 1);
  assert.equal(steps(-50), 1);
  assert.equal(steps(3.8), 3);
  assert.equal(steps(999), 12);
  assert.equal(steps(Number.NaN), 1);
  assert.equal(steps(Number.POSITIVE_INFINITY), 1);
  assert.equal(steps("7"), 1);
  assert.equal(steps(undefined), 1);
});

test("an over-long command batch is refused whole, not cut", () => {
  const commands = Array.from({ length: MAX_COMMANDS_PER_REQUEST + 1 }, (_, i) => ({
    type: "approve",
    engagementId: `e${i}`,
  }));
  const parsed = parseStepInput({ exercise: "hearth", commands });
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.match(parsed.error, /Nothing was applied or recorded/);
});

test("step commands keep only the known shapes and their fields", () => {
  const parsed = parseStepInput({
    commands: [
      { type: "approve", engagementId: "e1", role: "commander", extra: true },
      { type: "explode" },
      { type: "roe", roe: "OPEN" },
    ],
  });
  assert.deepEqual(parsed, {
    ok: true,
    value: { exercise: "hearth", steps: 1, commands: [{ type: "approve", engagementId: "e1" }] },
  });
});
