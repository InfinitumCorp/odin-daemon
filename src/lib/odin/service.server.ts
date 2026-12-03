import { recordAudit } from "./audit.server.ts";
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

/** Who acted. `role` is decided by identity.ts from a verified token, never by the request body. */
export interface Actor {
  role: Role;
  subject: string | null;
}

const DENIED = "Commander clearance required. The picture was not changed.";

async function assertClearance(
  id: ScenarioId,
  actor: Actor,
  tick: number,
  commands: Command[],
): Promise<void> {
  if (actor.role === "commander") return;
  if (commands.some(gated)) {
    await recordAudit({
      exercise: id,
      subject: actor.subject,
      role: actor.role,
      action: commands.find(gated)?.type ?? "command",
      outcome: "denied",
      tick,
      detail: "gated command refused for role",
      at: new Date().toISOString(),
    });
    throw new Error(DENIED);
  }
}

/** One audit entry per gated command, written before the engine sees it. */
async function auditCommands(
  id: ScenarioId,
  actor: Actor,
  tick: number,
  commands: Command[],
): Promise<void> {
  for (const command of commands) {
    if (!gated(command)) continue;
    const target =
      command.type === "approve" || command.type === "deny"
        ? command.engagementId
        : command.type === "launch"
          ? command.assetId
          : command.type === "adopt"
            ? command.coaId
            : command.roe;
    await recordAudit({
      exercise: id,
      subject: actor.subject,
      role: actor.role,
      action: command.type,
      outcome: "accepted",
      tick,
      detail: String(target),
      at: new Date().toISOString(),
    });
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
    const world = JSON.parse(raw) as World;
    if (!world || !Array.isArray(world.assets) || typeof world.tick !== "number") return null;
    return world;
  } catch (err) {
    console.error("[daemon] read failed", err);
    return null;
  }
}

type WorldWriter = (id: string, world: World) => Promise<void>;
let worldWriterForTest: WorldWriter | null = null;

/** Test seam: replaces the database write so a refused save can be simulated. */
export function setWorldWriterForTest(writer: WorldWriter | null): void {
  worldWriterForTest = writer;
}

/** Throws when a configured database refuses the write. */
async function writeDbStrict(id: string, world: World): Promise<void> {
  if (worldWriterForTest) return worldWriterForTest(id, world);
  if (!canPersist()) return;
  const { getSql } = await import("../db.ts");
  const sql = await getSql();
  await sql.query(
    `insert into odin_daemon.daemon_exercise (id, world, updated_at) values ($1, $2, now())
     on conflict (id) do update set world = excluded.world, updated_at = now()`,
    [id, JSON.stringify(world)],
  );
}

// Awaited by callers: a Worker may stop running un-awaited work once the
// response is sent, so a fire-and-forget write could be lost. Used for
// periodic saves, where a refused write is logged and the next save retries.
async function writeDb(id: string, world: World): Promise<void> {
  try {
    await writeDbStrict(id, world);
  } catch (err) {
    console.error("[daemon] write failed", err);
  }
}

const NOT_SAVED = "The command was not saved. The picture was not changed.";

/**
 * Persist a world that carries commands. If the database refuses, the change
 * is dropped and every gated command gets a "denied / not persisted" entry, so
 * the trail never claims an accepted action that did not take effect.
 */
async function saveCommanded(
  id: ScenarioId,
  actor: Actor,
  tick: number,
  commands: Command[],
  next: World,
): Promise<void> {
  try {
    await writeDbStrict(id, next);
  } catch (err) {
    console.error("[daemon] command write failed", err);
    for (const command of commands) {
      if (!gated(command)) continue;
      await recordAudit({
        exercise: id,
        subject: actor.subject,
        role: actor.role,
        action: command.type,
        outcome: "denied",
        tick,
        detail: "not persisted",
        at: new Date().toISOString(),
      });
    }
    throw new Error(NOT_SAVED);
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

export async function stepExercise(id: string, actor: Actor, steps: number, commands: Command[]): Promise<World> {
  const scenario = asScenario(id);
  const slot = await slotFor(id);
  await assertClearance(scenario, actor, slot.world.tick, commands);
  const n = Math.max(1, Math.min(12, Math.floor(steps)));
  return enqueue(slot, async () => {
    await auditCommands(scenario, actor, slot.world.tick, commands);
    const next = runSteps(slot.world, n, commands);
    if (commands.length > 0) {
      await saveCommanded(scenario, actor, slot.world.tick, commands, next);
    } else if (next.tick % 5 === 0) {
      await writeDb(id, next);
    }
    slot.world = next;
    return structuredClone(next);
  });
}

export async function resetExercise(scenario: ScenarioId, seed: number, actor: Actor): Promise<World> {
  const world = makeScenario(scenario, seed);
  const slot = slots().get(scenario) ?? { world, chain: Promise.resolve() };
  slots().set(scenario, slot);
  if (actor.role !== "commander") {
    await recordAudit({
      exercise: scenario,
      subject: actor.subject,
      role: actor.role,
      action: "reset",
      outcome: "denied",
      tick: slot.world.tick,
      detail: `seed ${seed}`,
      at: new Date().toISOString(),
    });
    throw new Error(DENIED);
  }
  await recordAudit({
    exercise: scenario,
    subject: actor.subject,
    role: actor.role,
    action: "reset",
    outcome: "accepted",
    tick: slot.world.tick,
    detail: `seed ${seed}`,
    at: new Date().toISOString(),
  });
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
