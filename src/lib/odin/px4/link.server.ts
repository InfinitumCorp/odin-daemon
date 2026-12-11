import type { World } from "../types.ts";
import type { LinkRead, Px4Message } from "./frame.ts";
import { encodeFrame, readLink } from "./frame.ts";
import { flightPlan } from "./plan.ts";

export interface Px4Endpoint {
  host: string;
  port: number;
}

export interface Px4Settings {
  addr: Px4Endpoint | null;
  bind: Px4Endpoint;
  sysid: number;
  arm: boolean;
}

export interface Px4Health {
  transport: "off" | "udp" | "unavailable";
  armCommands: boolean;
  heartbeats: number;
  lastSeenMs: number | null;
}

const state: Px4Health = {
  transport: "off",
  armCommands: false,
  heartbeats: 0,
  lastSeenMs: null,
};

let socket: import("node:dgram").Socket | null = null;
let socketKey = "";
let remote: Px4Endpoint | null = null;
let lastMessages: Px4Message[] = [];
let seq = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function envOf(): Record<string, string | undefined> {
  if (typeof process === "undefined") return {};
  return process.env;
}

export function parseHostPort(value: string): Px4Endpoint | null {
  const trimmed = value.trim();
  const idx = trimmed.lastIndexOf(":");
  if (idx <= 0) return null;
  const host = trimmed.slice(0, idx).trim();
  const port = Number(trimmed.slice(idx + 1));
  if (!host || !Number.isInteger(port) || port < 0 || port > 65535) return null;
  return { host, port };
}

function flagOn(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || /^(true|on|yes)$/i.test(value.trim());
}

export function px4Settings(env: Record<string, string | undefined> = envOf()): Px4Settings {
  const addrRaw = env.PX4_SITL_ADDR?.trim() ?? "";
  const bindRaw = env.PX4_SITL_BIND?.trim() || "0.0.0.0:14540";
  const sysidRaw = Number(env.PX4_SITL_SYSID);
  const sysid = Number.isInteger(sysidRaw) && sysidRaw >= 1 && sysidRaw <= 250 ? sysidRaw : 1;
  return {
    addr: addrRaw ? parseHostPort(addrRaw) : null,
    bind: parseHostPort(bindRaw) ?? { host: "0.0.0.0", port: 14540 },
    sysid,
    arm: flagOn(env.PX4_SITL_ARM),
  };
}

function nodeRuntime(): boolean {
  const ua = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent;
  if (typeof ua === "string" && /cloudflare/i.test(ua)) return false;
  return typeof process !== "undefined" && Boolean(process.versions?.node);
}

export function noteDatagram(bytes: Uint8Array): LinkRead {
  const read = readLink(bytes);
  if (read.heartbeats.length > 0) {
    state.heartbeats += read.heartbeats.length;
    state.lastSeenMs = Date.now();
  }
  return read;
}

export function px4Health(): Px4Health {
  return { ...state };
}

function messagesFor(world: World, settings: Px4Settings): Px4Message[] {
  const plan = flightPlan(world, { arm: settings.arm });
  const out: Px4Message[] = [];
  for (const intent of plan.intents) {
    if (intent.systemId !== settings.sysid) continue;
    out.push(...intent.messages);
  }
  return out;
}

function sendMessages(
  sock: import("node:dgram").Socket,
  addr: Px4Endpoint,
  messages: Px4Message[],
): void {
  for (const message of messages) {
    const bytes = encodeFrame(message, seq);
    seq = (seq + 1) & 0xff;
    sock.send(bytes, addr.port, addr.host);
  }
}

function startPump(): void {
  if (timer) return;
  const handle = setInterval(() => {
    if (!socket || !remote || lastMessages.length === 0) return;
    try {
      sendMessages(socket, remote, lastMessages);
    } catch (err) {
      console.error("[px4] send failed", err);
    }
  }, 200);
  if (typeof handle === "object" && handle && "unref" in handle) {
    (handle as { unref: () => void }).unref();
  }
  timer = handle;
}

async function stopSocket(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  lastMessages = [];
  remote = null;
  const sock = socket;
  socket = null;
  socketKey = "";
  if (!sock) return;
  await new Promise<void>((resolve) => sock.close(() => resolve()));
}

async function ensureSocket(bind: Px4Endpoint): Promise<import("node:dgram").Socket | null> {
  const key = `${bind.host}:${bind.port}`;
  if (socket && socketKey === key) return socket;
  await stopSocket();
  const spec = ["node:", "dgram"].join("");
  let dgram: typeof import("node:dgram");
  try {
    dgram = await import(spec);
  } catch {
    return null;
  }
  const sock = dgram.createSocket("udp4");
  sock.unref();
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      sock.close();
      reject(err);
    };
    sock.once("error", onError);
    sock.bind(bind.port, bind.host, () => {
      sock.off("error", onError);
      sock.on("error", (err) => console.error("[px4] socket error", err));
      sock.on("message", (msg: Uint8Array) => noteDatagram(msg));
      resolve();
    });
  });
  socket = sock;
  socketKey = key;
  return sock;
}

/**
 * After the tabletop step. Reads the picture and, when PX4_SITL_ADDR is set,
 * repeats that guidance to one SITL vehicle. Inbound datagrams update link
 * health only. They do not change engagements, ROE, or tasks.
 */
export async function mirrorToPx4(world: World): Promise<void> {
  const settings = px4Settings();
  state.armCommands = settings.arm;
  if (!settings.addr) {
    state.transport = "off";
    await stopSocket();
    return;
  }
  if (!nodeRuntime()) {
    state.transport = "unavailable";
    return;
  }
  try {
    const sock = await ensureSocket(settings.bind);
    if (!sock) {
      state.transport = "unavailable";
      return;
    }
    state.transport = "udp";
    remote = settings.addr;
    lastMessages = messagesFor(world, settings);
    sendMessages(sock, settings.addr, lastMessages);
    startPump();
  } catch (err) {
    state.transport = "unavailable";
    console.error("[px4] link failed", err);
  }
}
