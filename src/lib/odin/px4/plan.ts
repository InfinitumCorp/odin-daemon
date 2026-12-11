import { airframe } from "../models/index.ts";
import type { Asset, World } from "../types.ts";
import { CMD, MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, PX4_OFFBOARD_MODE } from "./dialect.ts";
import type { Px4Message } from "./frame.ts";

export type FlightBasis = "navigation" | "return" | "approved-intercept" | "hold" | "withheld";

export interface FlightIntent {
  assetId: string;
  callsign: string;
  systemId: number;
  basis: FlightBasis;
  reason: string;
  messages: Px4Message[];
}

export interface FlightPlan {
  tick: number;
  roe: World["roe"];
  intents: FlightIntent[];
}

export interface PlanOptions {
  /** When true, airborne guidance may include an arm command. Never force-arms. */
  arm?: boolean;
}

const NAN = quietNan();

function quietNan(): number {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, 0x7fc00000, true);
  return new DataView(buf).getFloat32(0, true);
}

/** Mobile airframes, stable system ids. Pads and fixed sensors are not vehicles. */
export function px4Vehicles(world: World): Asset[] {
  return world.assets
    .filter((asset) => asset.speed > 0)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function systemIdOf(vehicles: Asset[], assetId: string): number {
  return vehicles.findIndex((asset) => asset.id === assetId) + 1;
}

function station(asset: Asset, systemId: number, tick: number): Px4Message[] {
  return [
    {
      kind: "set-mode",
      targetSystem: systemId,
      customMode: PX4_OFFBOARD_MODE,
      baseMode: MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
    },
    {
      kind: "position",
      targetSystem: systemId,
      timeBootMs: tick * 1000,
      x: asset.pos.x,
      y: asset.pos.y,
      z: -asset.alt,
    },
  ];
}

function guide(world: World, asset: Asset, systemId: number): Px4Message[] {
  const aim = airframe(asset.klass).aim(world, asset);
  return [
    {
      kind: "set-mode",
      targetSystem: systemId,
      customMode: PX4_OFFBOARD_MODE,
      baseMode: MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
    },
    {
      kind: "position",
      targetSystem: systemId,
      timeBootMs: world.tick * 1000,
      x: aim.x,
      y: aim.y,
      z: -asset.alt,
    },
  ];
}

function rtl(systemId: number): Px4Message[] {
  return [
    {
      kind: "command",
      targetSystem: systemId,
      command: CMD.NAV_RETURN_TO_LAUNCH,
      confirmation: 0,
      params: [NAN, NAN, NAN, NAN, NAN, NAN, NAN],
    },
  ];
}

function withArm(messages: Px4Message[], systemId: number, arm: boolean): Px4Message[] {
  if (!arm) return messages;
  return [
    ...messages,
    {
      kind: "command",
      targetSystem: systemId,
      command: CMD.COMPONENT_ARM_DISARM,
      confirmation: 0,
      params: [1, 0, 0, 0, 0, 0, 0],
    },
  ];
}

function interceptApproved(world: World, asset: Asset): boolean {
  const task = asset.task;
  if (task?.kind !== "intercept" || !task.targetId) return false;
  return world.engagements.some(
    (engagement) =>
      engagement.state === "approved" &&
      engagement.shooterId === asset.id &&
      engagement.trackId === task.targetId,
  );
}

/**
 * Flight guidance for the picture after a step.
 * An intercept is sent toward the track only when that engagement is approved
 * and ROE is not HOLD. Otherwise the vehicle is told to hold its current point.
 * This does not approve, deny, or resolve anything. The tabletop still owns the shot.
 */
export function flightPlan(world: World, options: PlanOptions = {}): FlightPlan {
  const arm = options.arm === true;
  const vehicles = px4Vehicles(world);
  const intents: FlightIntent[] = [];
  for (const asset of vehicles) {
    if (asset.status !== "airborne" && asset.status !== "lost-link") continue;
    const systemId = systemIdOf(vehicles, asset.id);
    const task = asset.task;
    if (task?.kind === "intercept") {
      if (!interceptApproved(world, asset)) {
        intents.push({
          assetId: asset.id,
          callsign: asset.callsign,
          systemId,
          basis: "withheld",
          reason: "Intercept has no approved engagement. PX4 holds station.",
          messages: station(asset, systemId, world.tick),
        });
        continue;
      }
      if (world.roe === "HOLD") {
        intents.push({
          assetId: asset.id,
          callsign: asset.callsign,
          systemId,
          basis: "hold",
          reason: "ROE HOLD. The approved engagement is not released. PX4 holds station.",
          messages: withArm(station(asset, systemId, world.tick), systemId, arm),
        });
        continue;
      }
      intents.push({
        assetId: asset.id,
        callsign: asset.callsign,
        systemId,
        basis: "approved-intercept",
        reason: "Approved engagement with ROE clear. PX4 flies the intercept geometry.",
        messages: withArm(guide(world, asset, systemId), systemId, arm),
      });
      continue;
    }
    if (task?.kind === "rtb") {
      intents.push({
        assetId: asset.id,
        callsign: asset.callsign,
        systemId,
        basis: "return",
        reason: "Return to launch.",
        messages: withArm(rtl(systemId), systemId, arm),
      });
      continue;
    }
    intents.push({
      assetId: asset.id,
      callsign: asset.callsign,
      systemId,
      basis: "navigation",
      reason: "Tabletop task.",
      messages: withArm(guide(world, asset, systemId), systemId, arm),
    });
  }
  return { tick: world.tick, roe: world.roe, intents };
}
