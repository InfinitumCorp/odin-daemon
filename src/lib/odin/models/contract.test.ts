import assert from "node:assert/strict";
import test from "node:test";
import { makeScenario } from "../scenario.ts";
import type { Asset, AssetClass, Contact, World } from "../types.ts";
import { AIRFRAMES } from "./index.ts";

const CLASSES = Object.keys(AIRFRAMES) as AssetClass[];

function finitePoint(p: { x: number; y: number }): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function contactAt(x: number, y: number): Contact {
  return {
    id: "probe",
    pos: { x, y },
    vel: { x: 0, y: 0 },
    speed: 0,
    klass: "rotor",
    alive: true,
    route: [],
    routeI: 0,
    flagged: false,
  };
}

/** Every airframe is keyed by its own class, so a lookup can never hand back the wrong model. */
test("each airframe is registered under its own class", () => {
  for (const klass of CLASSES) {
    assert.equal(AIRFRAMES[klass].klass, klass);
  }
});

test("airframe layer, role and brief stay inside the documented ranges", () => {
  for (const klass of CLASSES) {
    const frame = AIRFRAMES[klass];
    assert.ok(frame.layer === "Observe" || frame.layer === "Act", `${klass} layer`);
    assert.ok(frame.role.length > 0, `${klass} role`);
    assert.ok(frame.method.length > 0, `${klass} method`);
    assert.ok(frame.linkFloor >= 0 && frame.linkFloor <= 1, `${klass} linkFloor`);
    assert.ok(frame.relayReach >= 0 && Number.isFinite(frame.relayReach), `${klass} relayReach`);
    assert.ok(frame.protectRadius >= 0 && Number.isFinite(frame.protectRadius), `${klass} protectRadius`);
    assert.ok(frame.protectFloor >= 0 && frame.protectFloor <= 1, `${klass} protectFloor`);
    assert.ok(frame.recharge >= 0 && Number.isFinite(frame.recharge), `${klass} recharge`);
    assert.ok(frame.brief.stance >= -1 && frame.brief.stance <= 1, `${klass} stance`);
    assert.ok(frame.brief.reach >= 0 && frame.brief.reach <= 1, `${klass} reach`);
    assert.ok(frame.brief.proposition.length > 0, `${klass} proposition`);
  }
});

/**
 * Sensing is a bounded tabletop probability: a hit is a probability in [0, 1]
 * with a positive, finite spread, and out-of-range sensing must not return
 * a number that could look like certainty.
 */
test("sense returns a bounded probability and a positive spread at every range", () => {
  for (const klass of CLASSES) {
    const frame = AIRFRAMES[klass];
    const world: World = makeScenario("hearth", 11);
    const asset = world.assets.find((a) => a.klass === klass);
    if (!asset) continue;
    for (const distance of [0, 1, 50, asset.sensor, asset.sensor * 3, 1e6]) {
      const hit = frame.sense(asset, contactAt(distance, 0), distance);
      if (hit === null) continue;
      assert.ok(Number.isFinite(hit.p), `${klass} p at ${distance}`);
      assert.ok(hit.p >= 0 && hit.p <= 1, `${klass} p in range at ${distance}: ${hit.p}`);
      assert.ok(Number.isFinite(hit.sigma) && hit.sigma > 0, `${klass} sigma at ${distance}`);
    }
  }
});

test("aim and launchTask always return finite waypoints", () => {
  for (const seed of [3, 19, 101]) {
    for (const scenario of ["hearth", "harbor", "gallery"] as const) {
      const world = makeScenario(scenario, seed);
      for (const asset of world.assets) {
        const frame = AIRFRAMES[asset.klass as AssetClass];
        assert.ok(finitePoint(frame.aim(world, asset)), `${asset.klass} aim`);
        const task = frame.launchTask(asset, { x: 0, y: 0 });
        assert.ok(finitePoint(task.waypoint), `${asset.klass} launch waypoint`);
      }
    }
  }
});

test("a launch never hands back the shared home object", () => {
  const world = makeScenario("hearth", 5);
  const asset: Asset | undefined = world.assets.find((a) => a.klass === "CHERUBIM");
  assert.ok(asset, "scenario has a CHERUBIM");
  const task = AIRFRAMES.CHERUBIM.launchTask(asset, { x: 10, y: 10 });
  assert.notEqual(task.waypoint, asset.home, "waypoint must be a copy");
  task.waypoint.x += 999;
  assert.notEqual(asset.home.x, task.waypoint.x, "mutating the task must not move the home");
});
