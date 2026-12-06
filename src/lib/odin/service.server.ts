import {
  isInf5Envelope,
  masterKey,
  openWorld,
  sealWorld,
} from "./at-rest.server.ts";
import { makeScenario } from "./scenario.ts";
import { runSteps } from "./step.ts";
import type { Command, ScenarioId, World } from "./types.ts";

export type Role = "observer" | "analyst" | "commander";

const SCENARIOS = new Set<ScenarioId>(["hearth", "harbor", "gallery"]);

interface Slot {
  world: World;
  chain: Promise<unknown>;
}

const g = globalThis as typeof globalThis & { __daemonSlots__?: Map<string, Slot> };

function slots(): Map<string, Slot> {
  if (!g.__daemonSlots__) g.__daemonSlots__ = new Map();
  return g.__daemonSlots__;
}

export function asRole(value: unknown): Role {
  if (value === "observer" || value === "analyst" || value === "commander") return value;
  return "observer";
}

export function asScenario(value: unknown): ScenarioId {
  if (value === "harbor" || value === "gallery" || value === "hearth") return value;
  return "hearth";
}

function gated(command: Command): boolean {
  return (
    command.type === "approve" ||
    command.type === "deny" ||
    command.type === "roe" ||
    command.type === "launch" ||
    command.type === "adopt"
  );
}

function assertClearance(role: Role, commands: Command[]): void {
  if (role === "commander") return;
  if (commands.some(gated)) {
    throw new Error("Commander clearance required. The picture was not changed.");
  }
}

function canPersist(): boolean {
  // Dev (Vite) has import.meta.glob for the PGLite fallback; a deployed Worker
  // persists only when DATABASE_URL points at Supabase. Plain `node --test`
  // has neither, so tests stay in memory.
  if (typeof (import.meta as { glob?: unknown }).glob === "function") return true;
  const url = typeof process !== "undefined" ? process.env.DATABASE_URL : undefined;
  return Boolean(url && url.trim());
}

async function readDb(id: string): Promise<World | null> {
  if (!canPersist()) return null;
  try {
    const { getSql } = await import("../db.ts");
    const sql = await getSql();
    const rows = await sql.query<{ world: string }>(
      "select world from odin_daemon.daemon_exercise where id = $1",
      [id],
    );
    const raw = rows[0]?.world;
    if (!raw) return null;
    // inf512-v1 at rest. Legacy rows hold plaintext JSON and migrate here
    // (and on the next write) when a master key is configured.
    let worldJson: string | null = raw;
    if (isInf5Envelope(raw)) {
      // Encrypted row without a configured key cannot be opened at all.
      worldJson = masterKey() ? await openWorld(id, raw) : null;
    }
    if (worldJson === null) {
      console.error(
        "[daemon] stored picture is an inf512 envelope but no master key is configured",
      );
      return null;
    }
    const world = JSON.parse(worldJson) as World;
    if (!world || !Array.isArray(world.assets) || typeof world.tick !== "number") return null;
    return world;
  } catch (err) {
    console.error("[daemon] read failed", err);
    return null;
  }
}

// Awaited by callers: a Worker may stop running un-awaited work once the
// response is sent, so a fire-and-forget write could be lost.
async function writeDb(id: string, world: World): Promise<void> {
  if (!canPersist()) return;
  try {
    const { getSql } = await import("../db.ts");
    const sql = await getSql();
    // inf512-v1 at rest: seal when a master key is configured, otherwise keep
    // the historical plaintext JSON (one warning logged by masterKey()).
    let stored = JSON.stringify(world);
    if (masterKey()) stored = await sealWorld(id, stored);
    await sql.query(
      `insert into odin_daemon.daemon_exercise (id, world, updated_at) values ($1, $2, now())
       on conflict (id) do update set world = excluded.world, updated_at = now()`,
      [id, stored],
    );
  } catch (err) {
    console.error("[daemon] write failed", err);
  }
}

function enqueue<T>(slot: Slot, job: () => Promise<T>): Promise<T> {
  const run = slot.chain.then(job, job);
  slot.chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function slotFor(id: string): Promise<Slot> {
  const existing = slots().get(id);
  if (existing) return existing;
  const stored = await readDb(id);
  const scenario = SCENARIOS.has(id as ScenarioId) ? (id as ScenarioId) : "hearth";
  const slot: Slot = { world: stored ?? makeScenario(scenario, 1107), chain: Promise.resolve() };
  slots().set(id, slot);
  if (!stored) await writeDb(id, slot.world);
  return slot;
}

export async function picture(id: string): Promise<World> {
  const slot = await slotFor(id);
  return enqueue(slot, async () => structuredClone(slot.world));
}

export async function stepExercise(id: string, role: Role, steps: number, commands: Command[]): Promise<World> {
  assertClearance(role, commands);
  const slot = await slotFor(id);
  const n = Math.max(1, Math.min(12, Math.floor(steps)));
  return enqueue(slot, async () => {
    const next = runSteps(slot.world, n, commands);
    slot.world = next;
    if (commands.length > 0 || next.tick % 5 === 0) await writeDb(id, next);
    return structuredClone(next);
  });
}

export async function resetExercise(scenario: ScenarioId, seed: number, role: Role): Promise<World> {
  if (role !== "commander") throw new Error("Commander clearance required. The picture was not changed.");
  const world = makeScenario(scenario, seed);
  const slot = slots().get(scenario) ?? { world, chain: Promise.resolve() };
  slots().set(scenario, slot);
  return enqueue(slot, async () => {
    slot.world = world;
    await writeDb(scenario, world);
    return structuredClone(world);
  });
}

export async function health(): Promise<{
  ok: true;
  product: "ODIN°";
  exercise: "DAEMON";
  note: string;
  exercises: string[];
}> {
  return {
    ok: true,
    product: "ODIN°",
    exercise: "DAEMON",
    note: "Simulated exercise. The server owns the picture. Not for operational use. A commander approves every engagement.",
    exercises: [...slots().keys()],
  };
}
