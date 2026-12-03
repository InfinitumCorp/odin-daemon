import assert from "node:assert/strict";
import test from "node:test";
import { ignoredReason } from "./service.server.ts";
import { makeScenario } from "./scenario.ts";
import { runSteps, stepWorld } from "./step.ts";
import type { Command, ScenarioId, World } from "./types.ts";

/**
 * The step loop writes no audit entries of its own. That is only sound if the
 * trail of accepted commands, each with the tick it was applied at, is enough to
 * rebuild the picture from the seed. This test drives a session the way the
 * server does (batches of steps, commands applied at the batch's first tick,
 * only commands the engine accepts are recorded) and then replays the record
 * from a fresh world. The two must match exactly.
 */

interface Batch {
  tick: number;
  steps: number;
  commands: Command[];
}

/** Pick the next commands from the live picture, the way an operator would. */
function commandsFor(world: World, batch: number): Command[] {
  const out: Command[] = [];
  if (batch % 10 === 0) out.push({ type: "roe", roe: batch % 20 === 0 ? "HOLD" : "TIGHT" });
  const pending = world.engagements.find((e) => e.state === "pending");
  if (pending && batch % 3 === 0) out.push({ type: "approve", engagementId: pending.id });
  if (batch % 7 === 0) {
    const docked = world.assets.find((a) => a.status === "docked");
    if (docked) out.push({ type: "launch", assetId: docked.id });
  }
  if (batch % 11 === 0) {
    const coa = world.coas[0];
    if (coa) out.push({ type: "adopt", coaId: coa.id });
  }
  return out;
}

/** Run a session as the server would and keep only what the trail would hold. */
function session(id: ScenarioId, seed: number, batches: number): { world: World; log: Batch[] } {
  let world = makeScenario(id, seed);
  const log: Batch[] = [];
  for (let b = 0; b < batches; b++) {
    const steps = 1 + (b % 12);
    const offered = commandsFor(world, b);
    const accepted = offered.filter((c) => ignoredReason(world, c) === null);
    log.push({ tick: world.tick, steps, commands: accepted });
    world = runSteps(world, steps, accepted);
  }
  return { world, log };
}

/** Rebuild the picture from the seed and the recorded trail alone. */
function replay(id: ScenarioId, seed: number, log: Batch[]): World {
  let world = makeScenario(id, seed);
  for (const batch of log) {
    assert.equal(world.tick, batch.tick, "replay reached the batch at the recorded tick");
    world = runSteps(world, batch.steps, batch.commands);
  }
  return world;
}

const SCENARIOS: ScenarioId[] = ["hearth", "harbor", "gallery"];
const SEEDS = [1, 7, 42];

for (const id of SCENARIOS) {
  for (const seed of SEEDS) {
    test(`${id} seed ${seed}: the accepted trail rebuilds the picture exactly`, () => {
      const live = session(id, seed, 60);
      const rebuilt = replay(id, seed, live.log);
      assert.deepEqual(rebuilt, live.world);
      assert.ok(
        live.log.some((b) => b.commands.length > 0),
        "the session issued at least one accepted command",
      );
    });
  }
}

test("a command the engine would ignore changes nothing, so leaving it out of the trail is safe", () => {
  const ghost: Command = { type: "approve", engagementId: "NO-SUCH-ENGAGEMENT" };
  assert.notEqual(ignoredReason(makeScenario("hearth", 1), ghost), null);
  const with_ = runSteps(makeScenario("hearth", 1), 3, [ghost]);
  const without = runSteps(makeScenario("hearth", 1), 3, []);
  assert.deepEqual(with_, without);
});

test("CONJURE forecasts are advisory: blanking them before every tick changes no outcome", () => {
  for (const id of SCENARIOS) {
    for (const seed of SEEDS) {
      let live = makeScenario(id, seed);
      let blanked = makeScenario(id, seed);
      for (let b = 0; b < 40; b++) {
        const steps = 1 + (b % 12);
        const offered = commandsFor(live, b);
        const accepted = offered.filter((c) => ignoredReason(live, c) === null);
        live = runSteps(live, steps, accepted);
        for (let i = 0; i < steps; i++) {
          // Nothing the engine does may read a forecast: emptying them before each tick must not move the picture.
          blanked.forecasts = [];
          blanked = stepWorld(blanked, i === 0 ? accepted : []);
        }
        assert.deepEqual(blanked, live, `${id} seed ${seed} batch ${b}`);
      }
    }
  }
});
