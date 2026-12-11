import {
  ALLOWED_COMMANDS,
  AUTOPILOT_COMPID,
  CMD,
  CRC_EXTRA,
  MAV_FRAME_LOCAL_NED,
  MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
  MSG,
  ODIN_COMPID,
  ODIN_SYSID,
  POSITION_TYPEMASK,
  PX4_OFFBOARD_MODE,
} from "./dialect.ts";

export interface SetModeMessage {
  kind: "set-mode";
  targetSystem: number;
  customMode: number;
  baseMode: number;
}

export interface PositionMessage {
  kind: "position";
  targetSystem: number;
  timeBootMs: number;
  x: number;
  y: number;
  z: number;
}

export interface CommandMessage {
  kind: "command";
  targetSystem: number;
  command: number;
  confirmation: number;
  params: [number, number, number, number, number, number, number];
}

export type Px4Message = SetModeMessage | PositionMessage | CommandMessage;

export interface DecodedFrame {
  msgid: number;
  sysid: number;
  compid: number;
  seq: number;
  payload: Uint8Array;
  known: boolean;
}

export interface Heartbeat {
  sysid: number;
  compid: number;
  type: number;
  autopilot: number;
  baseMode: number;
  customMode: number;
  systemStatus: number;
  armed: boolean;
}

export interface LocalPosition {
  sysid: number;
  timeBootMs: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface CommandAck {
  sysid: number;
  command: number;
  result: number;
}

export interface LinkRead {
  heartbeats: Heartbeat[];
  local: LocalPosition[];
  acks: CommandAck[];
  /** Frames that are not telemetry. Never turned into an exercise command. */
  ignored: number;
}

function crcAccumulate(byte: number, crc: number): number {
  let tmp = (byte ^ crc) & 0xff;
  tmp = (tmp ^ (tmp << 4)) & 0xff;
  return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
}

/** CRC-16/MCRF4XX over the header without the magic byte, the payload, then CRC_EXTRA. */
function crc16(headerAndPayload: Uint8Array, extra: number): number {
  let crc = 0xffff;
  for (const byte of headerAndPayload) crc = crcAccumulate(byte, crc);
  return crcAccumulate(extra, crc);
}

function trimTrailingZeros(payload: Uint8Array): Uint8Array {
  let end = payload.length;
  while (end > 0 && payload[end - 1] === 0) end -= 1;
  return payload.subarray(0, end);
}

function commandPayload(message: CommandMessage): Uint8Array {
  if (!ALLOWED_COMMANDS.has(message.command)) {
    throw new Error(`PX4 command ${message.command} is not allowed.`);
  }
  // 21196 is MAVLink's force-arm magic. Param 2 stays 0 so checks still apply.
  if (message.command === CMD.COMPONENT_ARM_DISARM && message.params[1] !== 0) {
    throw new Error("PX4 arming cannot skip safety checks.");
  }
  const buf = new Uint8Array(33);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < 7; i++) view.setFloat32(i * 4, message.params[i], true);
  view.setUint16(28, message.command, true);
  buf[30] = message.targetSystem & 0xff;
  buf[31] = AUTOPILOT_COMPID;
  buf[32] = message.confirmation & 0xff;
  return buf;
}

function modePayload(message: SetModeMessage): Uint8Array {
  if (
    message.customMode !== PX4_OFFBOARD_MODE ||
    message.baseMode !== MAV_MODE_FLAG_CUSTOM_MODE_ENABLED
  ) {
    throw new Error("PX4 mode changes are limited to offboard guidance.");
  }
  const buf = new Uint8Array(6);
  const view = new DataView(buf.buffer);
  view.setUint32(0, message.customMode, true);
  buf[4] = message.targetSystem & 0xff;
  buf[5] = message.baseMode & 0xff;
  return buf;
}

function positionPayload(message: PositionMessage): Uint8Array {
  const buf = new Uint8Array(53);
  const view = new DataView(buf.buffer);
  view.setUint32(0, message.timeBootMs >>> 0, true);
  view.setFloat32(4, message.x, true);
  view.setFloat32(8, message.y, true);
  view.setFloat32(12, message.z, true);
  view.setUint16(48, POSITION_TYPEMASK, true);
  buf[50] = message.targetSystem & 0xff;
  buf[51] = AUTOPILOT_COMPID;
  buf[52] = MAV_FRAME_LOCAL_NED;
  return buf;
}

function built(message: Px4Message): { msgid: number; payload: Uint8Array } {
  if (message.kind === "set-mode") return { msgid: MSG.SET_MODE, payload: modePayload(message) };
  if (message.kind === "position") {
    return { msgid: MSG.SET_POSITION_TARGET_LOCAL_NED, payload: positionPayload(message) };
  }
  return { msgid: MSG.COMMAND_LONG, payload: commandPayload(message) };
}

/** MAVLink 2 frame from this backend's ground-station id. Trailing zero bytes are trimmed. */
export function encodeFrame(message: Px4Message, seq: number): Uint8Array {
  const body = built(message);
  const extra = CRC_EXTRA[body.msgid];
  const payload = trimTrailingZeros(body.payload);
  const out = new Uint8Array(12 + payload.length);
  out[0] = 0xfd;
  out[1] = payload.length;
  out[4] = seq & 0xff;
  out[5] = ODIN_SYSID;
  out[6] = ODIN_COMPID;
  out[7] = body.msgid & 0xff;
  out[8] = (body.msgid >> 8) & 0xff;
  out[9] = (body.msgid >> 16) & 0xff;
  out.set(payload, 10);
  const crc = crc16(out.subarray(1, 10 + payload.length), extra);
  out[10 + payload.length] = crc & 0xff;
  out[11 + payload.length] = (crc >> 8) & 0xff;
  return out;
}

function splitFrames(buf: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let i = 0;
  while (i < buf.length) {
    if (buf[i] !== 0xfd) {
      i += 1;
      continue;
    }
    if (i + 10 > buf.length) break;
    const len = buf[i + 1];
    const incompat = buf[i + 2];
    // Signed frames (incompat bit 0) are not accepted.
    if ((incompat & 0x01) !== 0) {
      i += 1;
      continue;
    }
    const total = 12 + len;
    if (i + total > buf.length) break;
    out.push(buf.subarray(i, i + total));
    i += total;
  }
  return out;
}

export function decodeFrame(frame: Uint8Array): DecodedFrame | null {
  if (frame.length < 12 || frame[0] !== 0xfd) return null;
  if (frame[2] !== 0) return null;
  const len = frame[1];
  if (frame.length !== 12 + len) return null;
  const msgid = frame[7] | (frame[8] << 8) | (frame[9] << 16);
  const payload = frame.subarray(10, 10 + len);
  const extra = CRC_EXTRA[msgid];
  if (extra === undefined) {
    return { msgid, sysid: frame[5], compid: frame[6], seq: frame[4], payload, known: false };
  }
  const expect = crc16(frame.subarray(1, 10 + len), extra);
  const got = frame[10 + len] | (frame[11 + len] << 8);
  if (got !== expect) return null;
  return { msgid, sysid: frame[5], compid: frame[6], seq: frame[4], payload, known: true };
}

function padded(payload: Uint8Array, size: number): DataView {
  const buf = new Uint8Array(size);
  buf.set(payload.subarray(0, size));
  return new DataView(buf.buffer);
}

function parseHeartbeat(sysid: number, compid: number, payload: Uint8Array): Heartbeat {
  const view = padded(payload, 9);
  const baseMode = view.getUint8(6);
  return {
    sysid,
    compid,
    customMode: view.getUint32(0, true),
    type: view.getUint8(4),
    autopilot: view.getUint8(5),
    baseMode,
    systemStatus: view.getUint8(7),
    armed: (baseMode & 128) !== 0,
  };
}

function parseLocal(sysid: number, payload: Uint8Array): LocalPosition {
  const view = padded(payload, 28);
  return {
    sysid,
    timeBootMs: view.getUint32(0, true),
    x: view.getFloat32(4, true),
    y: view.getFloat32(8, true),
    z: view.getFloat32(12, true),
    vx: view.getFloat32(16, true),
    vy: view.getFloat32(20, true),
    vz: view.getFloat32(24, true),
  };
}

function parseAck(sysid: number, payload: Uint8Array): CommandAck {
  const view = padded(payload, 3);
  return { sysid, command: view.getUint16(0, true), result: view.getUint8(2) };
}

/**
 * Telemetry only. COMMAND_LONG, SET_MODE, and position targets are ignored.
 * Nothing returned here is an approve, deny, ROE, launch, or adopt.
 */
export function readLink(buf: Uint8Array): LinkRead {
  const out: LinkRead = { heartbeats: [], local: [], acks: [], ignored: 0 };
  for (const frame of splitFrames(buf)) {
    const decoded = decodeFrame(frame);
    if (!decoded || !decoded.known) {
      out.ignored += 1;
      continue;
    }
    if (decoded.msgid === MSG.HEARTBEAT) {
      out.heartbeats.push(parseHeartbeat(decoded.sysid, decoded.compid, decoded.payload));
    } else if (decoded.msgid === MSG.LOCAL_POSITION_NED) {
      out.local.push(parseLocal(decoded.sysid, decoded.payload));
    } else if (decoded.msgid === MSG.COMMAND_ACK) {
      out.acks.push(parseAck(decoded.sysid, decoded.payload));
    } else {
      out.ignored += 1;
    }
  }
  return out;
}
