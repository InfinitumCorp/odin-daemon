import { recordAudit } from "./audit.server.ts";
import { isKnownExercise } from "./exercise.ts";
import type { AuditEntry, AuditInput } from "./audit.ts";
import { airframe } from "./models/index.ts";
import {
  isInf5Envelope,
  masterKey,
  openWorld,
  sealWorld,
} from "./at-rest.server.ts";
import { mirrorToPx4, px4Health } from "./px4/link.server.ts";
import { makeScenario } from "./scenario.ts";
import { runSteps } from "./step.ts";
import type { Command, ScenarioId, World } from "./types.ts";

export type Role = "observer" | "analyst" | "commander";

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

export function isScenario(value: unknown): value is ScenarioId {
  return isKnownExercise(value);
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

/** Ticks between periodic saves of an uncommanded clock. */
const PERIODIC_SAVE_TICKS = 5;

/**
 * An audit write the database refuses means the action cannot be recorded, and
 * an unrecorded action is not applied (fail closed). The caller gets the same
 * 503 as a refused save: the picture did not change, so it can retry.
 */
async function audited(input: AuditInput): Promise<AuditEntry> {
  try {
    return await recordAudit(input);
  } catch (err) {
    console.error("[daemon] audit write refused", err);
    throw new Error(NOT_SAVED_MESSAGE);
  }
}

/**
 * Records that a change was refused or cancelled. A refusal must reach the
 * caller even when the database is the thing refusing, so a failure here is
 * logged and does not replace the refusal.
 */
async function bestEffortAudit(input: AuditInput): Promise<void> {
  try {
    await recordAudit(input);
  } catch (err) {
    console.error("[daemon] refusal audit write failed", err);
  }
}

const DENIED = "Commander clearance required. The picture was not changed.";

/** Thrown when a configured database refuses a save. The HTTP layer maps it to 503. */
export const NOT_SAVED_MESSAGE = "The command was not saved. The picture was not changed.";

/** Thrown when the stored picture cannot be read right now. Nothing was changed; the HTTP layer maps it to 503. */
export const NOT_READ_MESSAGE = "The exercise could not be read. Nothing was changed. Retry.";

async function assertClearance(
  id: ScenarioId,
  actor: Actor,
  tick: number,
  commands: Command[],
): Promise<void> {
  if (actor.role === "commander") return;
  // One refused entry per gated command, so a batch of three approvals leaves three
  // entries, not one. Each refused attempt is a separate act the trail must show.
  for (const command of commands.filter(gated)) {
    await audited({
      exercise: id,
      subject: actor.subject,
      role: actor.role,
      action: command.type,
      outcome: "denied",
      tick,
      detail: "gated command refused for role",
      at: new Date().toISOString(),
    });
  }
  if (commands.some(gated)) throw new Error(DENIED);
}

/**
 * Why the engine would ignore a gated command in this picture, or null when it
 * would apply it. Checked against the picture the command will be applied to,
 * so an "accepted" trail entry always means the engine acted on it.
 */
export function ignoredReason(world: World, command: Command): string | null {
  if (command.type === "approve" || command.type === "deny") {
    const engagement = world.engagements.find((e) => e.id === command.engagementId);
    if (!engagement) return "no such engagement";
    if (engagement.state !== "pending") return `engagement is ${engagement.state}, not pending`;
    return null;
  }
  if (command.type === "launch") {
    const asset = world.assets.find((a) => a.id === command.assetId);
    if (!asset) return "no such asset";
    if (asset.status !== "docked") return `asset is ${asset.status}, not docked`;
    if (!airframe(asset.klass).launchable) return `${asset.klass} is not launchable`;
    return null;
  }
  if (command.type === "adopt") {
    return world.coas.some((c) => c.id === command.coaId) ? null : "no such course of action";
  }
  return null;
}

/**
 * One audit entry per gated command, written before the engine sees it. A
 * command the engine would ignore is recorded as denied with its reason. Returns
 * the accepted entries, each with its seq.
 */
async function auditCommands(
  id: ScenarioId,
  actor: Actor,
  world: World,
  commands: Command[],
): Promise<Array<{ command: Command; seq: number }>> {
  const tick = world.tick;
  const written: Array<{ command: Command; seq: number }> = [];
  try {
    for (const command of commands) {
      if (!gated(command)) continue;
      const ignored = ignoredReason(world, command);
      if (ignored) {
        await audited({
          exercise: id,
          subject: actor.subject,
          role: actor.role,
          action: command.type,
          outcome: "denied",
          tick,
          detail: `ignored: ${ignored}`,
          at: new Date().toISOString(),
        });
        continue;
      }
      const target =
        command.type === "approve" || command.type === "deny"
          ? command.engagementId
          : command.type === "launch"
            ? command.assetId
            : command.type === "adopt"
              ? command.coaId
              : command.roe;
      const entry = await audited({
        exercise: id,
        subject: actor.subject,
        role: actor.role,
        action: command.type,
        outcome: "accepted",
        tick,
        detail: String(target),
        at: new Date().toISOString(),
      });
      written.push({ command, seq: entry.seq });
    }
  } catch (err) {
    // Commands already recorded as accepted were never applied. Cancel each one
    // on the trail, then refuse the whole request.
    console.error("[daemon] command audit refused", err);
    for (const { command, seq } of written) {
      await bestEffortAudit({
        exercise: id,
        subject: actor.subject,
        role: actor.role,
        action: command.type,
        outcome: "denied",
        tick,
        detail: `not applied; cancels accepted seq ${seq}`,
        at: new Date().toISOString(),
      });
    }
    throw new Error(NOT_SAVED_MESSAGE);
  }
  return written;
}

function canPersist(): boolean {
  // Dev (Vite) has import.meta.glob for the PGLite fallback; a deployed Worker
  // persists only when DATABASE_URL points at Supabase. Plain `node --test`
  // has neither, so tests stay in memory.
  if (typeof (import.meta as { glob?: unknown }).glob === "function") return true;
  const url = typeof process !== "undefined" ? process.env.DATABASE_URL : undefined;
  return Boolean(url && url.trim());
}

type RawReader = (id: string) => Promise<string | null>;
let rawReaderForTest: RawReader | null = null;

/** Test seam: replaces the stored-row read, so a failed or malformed read can be simulated. */
export function setRawReaderForTest(reader: RawReader | null): void {
  rawReaderForTest = reader;
}

async function readRaw(id: string): Promise<string | null> {
  const { getSql } = await import("../db.ts");
  const sql = await getSql();
  const rows = await sql.query<{ world: string }>(
    "select world from odin_daemon.daemon_exercise where id = $1",
    [id],
  );
  return rows[0]?.world || null;
}

/**
 * The stored picture, or null when no row exists yet (a new exercise).
 *
 * A read that fails, and a row that does not parse, both throw. Neither may be
 * treated as "no row": the caller would seed a fresh world and the write would
 * overwrite the stored picture. The read failure is reported as NOT_READ, so
 * the HTTP layer can ask the caller to retry.
 */
async function readDb(id: string): Promise<World | null> {
  let raw: string | null = null;
  try {
    if (rawReaderForTest) raw = await rawReaderForTest(id);
    else if (canPersist()) raw = await readRaw(id);
    // inf512-v1 at rest: a sealed row is opened here; legacy rows hold plaintext
    // JSON and migrate on the next write when a master key is configured.
    if (raw !== null && isInf5Envelope(raw)) {
      if (!masterKey()) {
        console.error("[daemon] stored picture is an inf512 envelope but no master key is configured");
        throw new Error("no master key for a sealed picture");
      }
      raw = await openWorld(id, raw);
    }
  } catch (err) {
    console.error("[daemon] read failed", err);
    throw new Error(NOT_READ_MESSAGE);
  }
  if (raw === null) return null;
  const world = JSON.parse(raw) as World;
  if (!world || !Array.isArray(world.assets) || typeof world.tick !== "number") {
    throw new Error("The stored exercise is malformed. Nothing was changed.");
  }
  return world;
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
  // inf512-v1 at rest: seal when a master key is configured, otherwise keep
  // the historical plaintext JSON (one warning logged by masterKey()).
  let stored = JSON.stringify(world);
  if (masterKey()) stored = await sealWorld(id, stored);
  await sql.query(
    `insert into odin_daemon.daemon_exercise (id, world, updated_at) values ($1, $2, now())
     on conflict (id) do update set world = excluded.world, updated_at = now()`,
    [id, stored],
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

const NOT_SAVED = NOT_SAVED_MESSAGE;

/**
 * Persist a world that carries commands. The accepted entry for each gated
 * command is already in the chain (audit comes before the engine), so when the
 * database refuses, the change is dropped and each command gets a follow-up
 * "denied" entry that names the accepted entry it cancels. Read together, the
 * pair never leaves an action that looks applied but was not saved.
 */
async function saveCommanded(
  id: ScenarioId,
  actor: Actor,
  tick: number,
  written: Array<{ command: Command; seq: number }>,
  next: World,
): Promise<void> {
  try {
    await writeDbStrict(id, next);
  } catch (err) {
    console.error("[daemon] command write failed", err);
    for (const { command, seq } of written) {
      await bestEffortAudit({
        exercise: id,
        subject: actor.subject,
        role: actor.role,
        action: command.type,
        outcome: "denied",
        tick,
        detail: `not persisted; cancels accepted seq ${seq}`,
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
  // Another request may have opened this exercise while the read was in flight.
  // Its slot is the live picture; replacing it would drop whatever it already applied.
  // No await sits between this check and the set below, so the check is race-free.
  const raced = slots().get(id);
  if (raced) return raced;
  const scenario = isKnownExercise(id) ? id : "hearth";
  const slot: Slot = { world: stored ?? makeScenario(scenario, 1107), chain: Promise.resolve() };
  slots().set(id, slot);
  if (!stored) await writeDb(id, slot.world);
  return slot;
}

export async function picture(id: string): Promise<World> {
  const slot = await slotFor(id);
  return enqueue(slot, async () => structuredClone(slot.world));
}

export async function stepExercise(
  id: string,
  actor: Actor,
  steps: number,
  commands: Command[],
): Promise<World> {
  const scenario = asScenario(id);
  const slot = await slotFor(id);
  await assertClearance(scenario, actor, slot.world.tick, commands);
  const n = Math.max(1, Math.min(12, Math.floor(steps)));
  return enqueue(slot, async () => {
    const written = await auditCommands(scenario, actor, slot.world, commands);
    const next = runSteps(slot.world, n, commands);
    if (commands.length > 0) {
      await saveCommanded(scenario, actor, slot.world.tick, written, next);
    } else if (
      Math.floor(next.tick / PERIODIC_SAVE_TICKS) >
      Math.floor(slot.world.tick / PERIODIC_SAVE_TICKS)
    ) {
      // Save whenever the clock passes a multiple of PERIODIC_SAVE_TICKS. A
      // check on `tick % 5 === 0` missed the mark when a multi-step request
      // jumped over it, so a cold start could roll back more than intended.
      await writeDb(id, next);
    }
    slot.world = next;
    await mirrorToPx4(next);
    return structuredClone(next);
  });
}

export async function resetExercise(
  scenario: ScenarioId,
  seed: number,
  actor: Actor,
): Promise<World> {
  const world = makeScenario(scenario, seed);
  const slot = await slotFor(scenario);
  if (actor.role !== "commander") {
    await audited({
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
  return enqueue(slot, async () => {
    // The accepted entry is written inside the slot queue, so the trail shows a
    // reset in the order the picture applies it. Written before the queue, a
    // step that was already running could be applied before the reset yet be
    // recorded after it.
    const accepted = await audited({
      exercise: scenario,
      subject: actor.subject,
      role: actor.role,
      action: "reset",
      outcome: "accepted",
      tick: slot.world.tick,
      detail: `seed ${seed}`,
      at: new Date().toISOString(),
    });
    // Save first: a refused write leaves the picture as it was and is audited, like a command.
    try {
      await writeDbStrict(scenario, world);
    } catch (err) {
      console.error("[daemon] reset write failed", err);
      await bestEffortAudit({
        exercise: scenario,
        subject: actor.subject,
        role: actor.role,
        action: "reset",
        outcome: "denied",
        tick: slot.world.tick,
        detail: `seed ${seed}; not persisted; cancels accepted seq ${accepted.seq}`,
        at: new Date().toISOString(),
      });
      throw new Error(NOT_SAVED);
    }
    slot.world = world;
    await mirrorToPx4(world);
    return structuredClone(world);
  });
}

export async function health(): Promise<{
  ok: true;
  product: "ODIN°";
  exercise: "DAEMON";
  note: string;
  exercises: string[];
  px4: ReturnType<typeof px4Health>;
}> {
  return {
    ok: true,
    product: "ODIN°",
    exercise: "DAEMON",
    note: "Simulated exercise. The server owns the picture. Not for operational use. A commander approves every engagement.",
    exercises: [...slots().keys()],
    px4: px4Health(),
  };
}
