import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { describe, test } from "node:test";
import { makeScenario } from "../scenario.ts";
import { picture, resetExercise, stepExercise } from "../service.server.ts";
import { stepWorld } from "../step.ts";
import type { Asset, Track, World } from "../types.ts";
import { CMD } from "./dialect.ts";
import { decodeFrame, encodeFrame, readLink } from "./frame.ts";
import { mirrorToPx4, noteDatagram, px4Health, px4Settings } from "./link.server.ts";
import { flightPlan, px4Vehicles } from "./plan.ts";

const HEARTBEAT = "fd09000000ffbe0000000000000006080004033d48";
const SET_MODE = "fd06000001ffbe0b000000000600010185c4";
const RTL =
  "fd20000007ffbe4c00000000c07f0000c07f0000c07f0000c07f0000c07f0000c07f0000c07f1400010100ba";
const POSITION =
  "fd35000003ffbe54000000000000000020410000a041000020c20000000000000000000000000000000000000000000000000000000000000000f80d0101015f8e";
const LOCAL = "fd1c000004ffbe200000e80300000000c03f000020c00000f0c1000000000000803f000000bfcc7b";
const ARM =
  "fd21000005ffbe4c00000000803f00000000000000000000000000000000000000000000000090010101012bf2";

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function fromHex(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "hex"));
}

test("frames match MAVLink 2 common-dialect bytes", () => {
  const nan = quietNan();
  assert.equal(
    hex(
      encodeFrame(
        {
          kind: "set-mode",
          targetSystem: 1,
          customMode: 6 << 16,
          baseMode: 1,
        },
        1,
      ),
    ),
    SET_MODE,
  );
  assert.equal(
    hex(
      encodeFrame(
        {
          kind: "position",
          targetSystem: 1,
          timeBootMs: 0,
          x: 10,
          y: 20,
          z: -40,
        },
        3,
      ),
    ),
    POSITION,
  );
  assert.equal(
    hex(
      encodeFrame(
        {
          kind: "command",
          targetSystem: 1,
          command: CMD.NAV_RETURN_TO_LAUNCH,
          confirmation: 0,
          params: [nan, nan, nan, nan, nan, nan, nan],
        },
        7,
      ),
    ),
    RTL,
  );
  assert.equal(
    hex(
      encodeFrame(
        {
          kind: "command",
          targetSystem: 1,
          command: CMD.COMPONENT_ARM_DISARM,
          confirmation: 1,
          params: [1, 0, 0, 0, 0, 0, 0],
        },
        5,
      ),
    ),
    ARM,
  );
});

test("the encoder rejects flight termination, force-arm, and other modes", () => {
  assert.throws(
    () =>
      encodeFrame(
        {
          kind: "command",
          targetSystem: 1,
          command: 185,
          confirmation: 0,
          params: [0, 0, 0, 0, 0, 0, 0],
        },
        0,
      ),
    /not allowed/,
  );
  assert.throws(
    () =>
      encodeFrame(
        {
          kind: "command",
          targetSystem: 1,
          command: CMD.COMPONENT_ARM_DISARM,
          confirmation: 0,
          params: [1, 21196, 0, 0, 0, 0, 0],
        },
        0,
      ),
    /safety checks/,
  );
  assert.throws(
    () => encodeFrame({ kind: "set-mode", targetSystem: 1, customMode: 4 << 16, baseMode: 1 }, 0),
    /offboard/,
  );
});

test("inbound command frames are telemetry-ignored and do not approve", () => {
  const rtl = readLink(fromHex(RTL));
  assert.equal(rtl.heartbeats.length, 0);
  assert.equal(rtl.local.length, 0);
  assert.equal(rtl.acks.length, 0);
  assert.equal(rtl.ignored, 1);
  assert.equal("engagements" in rtl, false);

  const beat = readLink(fromHex(HEARTBEAT));
  assert.equal(beat.heartbeats.length, 1);
  assert.equal(beat.heartbeats[0]?.type, 6);
  assert.equal(beat.heartbeats[0]?.autopilot, 8);
  assert.equal(beat.heartbeats[0]?.armed, false);
  assert.equal(beat.heartbeats[0]?.systemStatus, 4);

  const local = readLink(fromHex(LOCAL));
  assert.equal(local.local.length, 1);
  assert.equal(local.local[0]?.timeBootMs, 1000);
  assert.ok(Math.abs((local.local[0]?.x ?? 0) - 1.5) < 1e-6);
  assert.ok(Math.abs((local.local[0]?.y ?? 0) + 2.5) < 1e-6);
  assert.ok(Math.abs((local.local[0]?.z ?? 0) + 30) < 1e-5);

  const noted = noteDatagram(fromHex(HEARTBEAT));
  assert.equal(noted.heartbeats.length, 1);
  const ignored = noteDatagram(fromHex(RTL));
  assert.equal(ignored.ignored, 1);
  assert.equal(ignored.heartbeats.length, 0);
});

test("stock scenarios give AZRAIL-1 system id 1 and no intercept without approval", () => {
  const world = makeScenario("hearth", 42);
  const vehicles = px4Vehicles(world);
  assert.equal(vehicles[0]?.id, "AZ-1");
  const plan = flightPlan(world);
  assert.equal(plan.roe, "HOLD");
  assert.equal(
    plan.intents.some((intent) => intent.basis === "approved-intercept" || intent.basis === "hold"),
    false,
  );
  const az = plan.intents.find((intent) => intent.assetId === "AZ-1");
  assert.equal(az?.systemId, 1);
  assert.equal(az?.basis, "navigation");
  assert.equal(
    plan.intents.some((intent) => intent.messages.some((message) => message.kind === "command")),
    false,
  );
  assert.deepEqual(flightPlan(world), plan);
});

test("a pending intercept is not flown toward the track", () => {
  const world = armedGallery();
  world.engagements[0].state = "pending";
  const shooter = azrail(world);
  shooter.task = { kind: "intercept", targetId: "T-TEST", waypoint: { ...world.tracks[0].pos } };
  const before = structuredClone(world);
  const plan = flightPlan(world);
  assert.deepEqual(world, before);
  const intent = plan.intents.find((item) => item.assetId === shooter.id);
  assert.equal(intent?.basis, "withheld");
  const position = intent?.messages.find((message) => message.kind === "position");
  assert.equal(position?.kind, "position");
  if (position?.kind !== "position") return;
  assert.ok(Math.abs(position.x - shooter.pos.x) < 1e-6);
  assert.ok(Math.abs(position.y - shooter.pos.y) < 1e-6);
  assert.ok(
    Math.hypot(position.x - world.tracks[0].pos.x, position.y - world.tracks[0].pos.y) > 50,
  );
  assert.equal(
    intent?.messages.some((message) => message.kind === "command"),
    false,
  );
});

test("HOLD keeps an approved shot unresolved and PX4 holds station", () => {
  const world = armedGallery();
  const next = stepWorld(world, [{ type: "approve", engagementId: "E-TEST" }]);
  assert.equal(next.roe, "HOLD");
  assert.equal(next.engagements[0]?.state, "approved");
  assert.equal(next.contacts[0]?.alive, true);
  const shooter = azrail(next);
  const intent = flightPlan(next).intents.find((item) => item.assetId === shooter.id);
  assert.equal(intent?.basis, "hold");
  const position = intent?.messages.find((message) => message.kind === "position");
  assert.equal(position?.kind, "position");
  if (position?.kind !== "position") return;
  assert.ok(Math.abs(position.x - shooter.pos.x) < 1e-6);
  assert.ok(Math.abs(position.y - shooter.pos.y) < 1e-6);
  assert.ok(Math.hypot(position.x - next.tracks[0].pos.x, position.y - next.tracks[0].pos.y) > 20);
});

test("an approved intercept inside TIGHT but outside the bubble is navigation only", () => {
  const world = armedGallery();
  const shooter = azrail(world);
  const far = { x: shooter.pos.x + 1000, y: shooter.pos.y };
  world.tracks[0].pos = { ...far };
  world.contacts[0].pos = { ...far };
  world.engagements[0].state = "approved";
  shooter.task = { kind: "intercept", targetId: "T-TEST", waypoint: { ...far } };
  const next = stepWorld(world, [{ type: "roe", roe: "TIGHT" }]);
  assert.equal(next.engagements[0]?.state, "approved");
  assert.equal(next.contacts[0]?.alive, true);
  const moved = azrail(next);
  const intent = flightPlan(next).intents.find((item) => item.assetId === moved.id);
  assert.equal(intent?.basis, "approved-intercept");
  const position = intent?.messages.find((message) => message.kind === "position");
  assert.equal(position?.kind, "position");
  if (position?.kind !== "position") return;
  const toTrack = Math.hypot(position.x - next.tracks[0].pos.x, position.y - next.tracks[0].pos.y);
  const toShip = Math.hypot(position.x - moved.pos.x, position.y - moved.pos.y);
  assert.ok(toTrack < toShip);
  assert.equal(
    intent?.messages.some(
      (message) => message.kind === "command" && message.command !== CMD.COMPONENT_ARM_DISARM,
    ),
    false,
  );
});

test("arming is opt-in and is not attached to a withheld intercept", () => {
  const world = armedGallery();
  world.engagements[0].state = "pending";
  const shooter = azrail(world);
  shooter.task = { kind: "intercept", targetId: "T-TEST", waypoint: { ...world.tracks[0].pos } };
  const withheld = flightPlan(world, { arm: true }).intents.find(
    (item) => item.assetId === shooter.id,
  );
  assert.equal(withheld?.basis, "withheld");
  assert.equal(
    withheld?.messages.some((message) => message.kind === "command"),
    false,
  );
  shooter.task = { kind: "rtb", waypoint: { ...shooter.home } };
  const back = flightPlan(world, { arm: true }).intents.find((item) => item.assetId === shooter.id);
  assert.equal(back?.basis, "return");
  const arm = back?.messages.find(
    (message) => message.kind === "command" && message.command === 400,
  );
  assert.equal(arm?.kind, "command");
  if (arm?.kind !== "command") return;
  assert.equal(arm.params[1], 0);
});

test("deny and adopt do not clear a shot for PX4", () => {
  const denied = stepWorld(armedGallery(), [{ type: "deny", engagementId: "E-TEST" }]);
  assert.equal(denied.engagements[0]?.state, "denied");
  assert.equal(
    flightPlan(denied).intents.some((intent) => intent.basis === "approved-intercept"),
    false,
  );
  const adopted = stepWorld(armedGallery(), [{ type: "adopt", coaId: "commit" }]);
  assert.equal(adopted.engagements[0]?.state, "pending");
  assert.equal(
    flightPlan(adopted).intents.some(
      (intent) => intent.basis === "approved-intercept" || intent.basis === "hold",
    ),
    false,
  );
});

describe("link process", { concurrency: 1 }, () => {
  test("an observer still cannot approve, and PX4 is not given an intercept", async () => {
    await resetExercise("gallery", 11, { role: "commander", subject: "test-commander" });
    await assert.rejects(
      () => stepExercise("gallery", { role: "observer", subject: null }, 1, [{ type: "approve", engagementId: "E-NO" }]),
      /Commander clearance/,
    );
    const world = await picture("gallery");
    const plan = flightPlan(world);
    assert.equal(
      plan.intents.some(
        (intent) => intent.basis === "approved-intercept" || intent.basis === "hold",
      ),
      false,
    );
  });

  test("the UDP bridge sends guidance and does not treat a reply as an approval", async () => {
    const previousAddr = process.env.PX4_SITL_ADDR;
    const previousBind = process.env.PX4_SITL_BIND;
    const previousArm = process.env.PX4_SITL_ARM;
    const sitl = createSocket("udp4");
    sitl.unref();
    try {
      await new Promise<void>((resolve) => sitl.bind(0, "127.0.0.1", () => resolve()));
      const sitlPort = sitl.address().port;
      const received = new Promise<{ packet: Uint8Array; replyPort: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no datagram")), 2000);
        sitl.once("message", (msg: Uint8Array, rinfo: { port: number }) => {
          clearTimeout(timer);
          resolve({ packet: new Uint8Array(msg), replyPort: rinfo.port });
        });
      });
      process.env.PX4_SITL_ADDR = `127.0.0.1:${sitlPort}`;
      process.env.PX4_SITL_BIND = "127.0.0.1:0";
      process.env.PX4_SITL_ARM = "0";
      const world = makeScenario("hearth", 5);
      const before = structuredClone(world);
      await mirrorToPx4(world);
      assert.deepEqual(world, before);
      const { packet, replyPort } = await received;
      const decoded = decodeFrame(packet);
      assert.equal(decoded?.known, true);
      assert.equal(decoded?.msgid, 11);
      sitl.send(fromHex(HEARTBEAT), replyPort, "127.0.0.1");
      await new Promise((resolve) => setTimeout(resolve, 50));
      const health = px4Health();
      assert.equal(health.transport, "udp");
      assert.equal(health.armCommands, false);
      assert.ok(health.heartbeats >= 1);
      assert.equal(
        world.engagements.every((engagement) => engagement.state !== "approved"),
        true,
      );
    } finally {
      if (previousAddr === undefined) delete process.env.PX4_SITL_ADDR;
      else process.env.PX4_SITL_ADDR = previousAddr;
      if (previousBind === undefined) delete process.env.PX4_SITL_BIND;
      else process.env.PX4_SITL_BIND = previousBind;
      if (previousArm === undefined) delete process.env.PX4_SITL_ARM;
      else process.env.PX4_SITL_ARM = previousArm;
      await mirrorToPx4(makeScenario("hearth", 5));
      await new Promise<void>((resolve) => sitl.close(() => resolve()));
    }
  });

  test("SITL settings default off and do not echo a secret", () => {
    const previousAddr = process.env.PX4_SITL_ADDR;
    const previousArm = process.env.PX4_SITL_ARM;
    delete process.env.PX4_SITL_ADDR;
    delete process.env.PX4_SITL_ARM;
    try {
      assert.equal(px4Settings().addr, null);
      assert.equal(px4Settings().arm, false);
      assert.deepEqual(px4Settings({ PX4_SITL_ADDR: "127.0.0.1:14580", PX4_SITL_ARM: "1" }).addr, {
        host: "127.0.0.1",
        port: 14580,
      });
      assert.equal(px4Settings({ PX4_SITL_ADDR: "not a host" }).addr, null);
    } finally {
      if (previousAddr === undefined) delete process.env.PX4_SITL_ADDR;
      else process.env.PX4_SITL_ADDR = previousAddr;
      if (previousArm === undefined) delete process.env.PX4_SITL_ARM;
      else process.env.PX4_SITL_ARM = previousArm;
    }
  });
});

function quietNan(): number {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, 0x7fc00000, true);
  return new DataView(buf).getFloat32(0, true);
}

function azrail(world: World): Asset {
  const shooter = world.assets.find((asset) => asset.klass === "AZRAIL");
  if (!shooter) throw new Error("missing AZRAIL");
  return shooter;
}

function armedGallery(): World {
  const world = makeScenario("gallery", 3);
  const shooter = azrail(world);
  const contact = world.contacts[0];
  contact.alive = true;
  contact.pos = { x: shooter.pos.x + 80, y: shooter.pos.y };
  contact.vel = { x: 0, y: 0 };
  shooter.link = 1;
  shooter.status = "airborne";
  const track: Track = {
    id: "T-TEST",
    pos: { ...contact.pos },
    vel: { x: 0, y: 0 },
    cov: 30,
    klass: "rotor",
    confidence: 0.9,
    hostile: true,
    last: world.tick,
    sensors: [shooter.id],
  };
  world.tracks = [track];
  world.engagements = [
    {
      id: "E-TEST",
      shooterId: shooter.id,
      trackId: track.id,
      state: "pending",
      pk: 1,
      reason: "test",
    },
  ];
  world.roe = "HOLD";
  return world;
}
