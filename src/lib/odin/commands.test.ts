import assert from "node:assert/strict";
import test from "node:test";
import { commandsOf, MAX_COMMANDS_PER_REQUEST, tooManyCommands } from "./commands.ts";

test("only the known command shapes pass, rebuilt with just their own fields", () => {
  const out = commandsOf([
    { type: "approve", engagementId: "e1", extra: "dropped" },
    { type: "deny", engagementId: 7 },
    { type: "launch", assetId: "a1" },
    { type: "adopt", coaId: "shadow" },
    { type: "roe", roe: "TIGHT" },
    { type: "roe", roe: "OPEN" },
    { type: "teleport" },
    null,
    "approve",
  ]);
  assert.deepEqual(out, [
    { type: "approve", engagementId: "e1" },
    { type: "launch", assetId: "a1" },
    { type: "adopt", coaId: "shadow" },
    { type: "roe", roe: "TIGHT" },
  ]);
});

test("a non-array value yields no commands", () => {
  assert.deepEqual(commandsOf({ type: "roe", roe: "HOLD" }), []);
  assert.deepEqual(commandsOf(undefined), []);
});

test("the parser never returns more than the cap", () => {
  const many = Array.from({ length: MAX_COMMANDS_PER_REQUEST + 5 }, (_, i) => ({
    type: "launch",
    assetId: `a${i}`,
  }));
  assert.equal(commandsOf(many).length, MAX_COMMANDS_PER_REQUEST);
});

test("a request over the cap is flagged for refusal, not cut", () => {
  const at = Array.from({ length: MAX_COMMANDS_PER_REQUEST }, () => ({ type: "roe", roe: "HOLD" }));
  assert.equal(tooManyCommands(at), false);
  assert.equal(tooManyCommands([...at, { type: "roe", roe: "TIGHT" }]), true);
  assert.equal(tooManyCommands(undefined), false);
  assert.equal(tooManyCommands({ length: 99 }), false);
});
