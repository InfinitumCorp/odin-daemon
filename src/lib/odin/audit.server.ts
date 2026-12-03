import { type AuditEntry, type AuditInput, GENESIS, AUDIT_MEMORY_LIMIT, hashEntry } from "./audit.ts";
import type { Actor } from "./service.server.ts";
import type { ScenarioId } from "./types.ts";

interface ChainHead {
  seq: number;
  hash: string;
}

interface AuditState {
  heads: Map<string, ChainHead>;
  loaded: Set<string>;
  memory: Map<string, AuditEntry[]>;
  /** One append at a time per exercise, so two appends in one isolate never share a seq. */
  queues: Map<string, Promise<unknown>>;
}

const g = globalThis as typeof globalThis & { __odinAudit__?: AuditState };

/** How many times a write is retried after another isolate claimed the same seq. */
const MAX_APPEND_ATTEMPTS = 3;

function state(): AuditState {
  if (!g.__odinAudit__) {
    g.__odinAudit__ = { heads: new Map(), loaded: new Set(), memory: new Map(), queues: new Map() };
  }
  return g.__odinAudit__;
}

// Same rule as service.server.ts: persist when Vite has its dev DB, or when a
// DATABASE_URL is configured. Plain `node --test` keeps the trail in memory.
function canPersist(): boolean {
  if (typeof (import.meta as { glob?: unknown }).glob === "function") return true;
  const url = typeof process !== "undefined" ? process.env.DATABASE_URL : undefined;
  return Boolean(url && url.trim());
}

async function loadHead(exercise: ScenarioId): Promise<ChainHead> {
  const s = state();
  if (!s.loaded.has(exercise)) {
    if (canPersist()) {
      const { getSql } = await import("../db.ts");
      const sql = await getSql();
      const rows = await sql.query<{ seq: number; hash: string }>(
        "select seq, hash from odin_daemon.odin_audit where exercise = $1 order by seq desc limit 1",
        [exercise],
      );
      if (rows[0]) s.heads.set(exercise, { seq: Number(rows[0].seq), hash: rows[0].hash });
    }
    s.loaded.add(exercise);
  }
  return s.heads.get(exercise) ?? { seq: 0, hash: GENESIS };
}

type AuditWriter = (entry: AuditEntry) => Promise<void>;
let auditWriterForTest: AuditWriter | null = null;

/** Test seam: replaces the database insert, so a refused audit write can be simulated. */
export function setAuditWriterForTest(writer: AuditWriter | null): void {
  auditWriterForTest = writer;
}

async function persist(entry: AuditEntry): Promise<void> {
  if (auditWriterForTest) return auditWriterForTest(entry);
  const { getSql } = await import("../db.ts");
  const sql = await getSql();
  await sql.query(
    `insert into odin_daemon.odin_audit
       (exercise, seq, at, subject, role, action, outcome, tick, detail, prev, hash)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      entry.exercise,
      entry.seq,
      entry.at,
      entry.subject,
      entry.role,
      entry.action,
      entry.outcome,
      entry.tick,
      entry.detail,
      entry.prev,
      entry.hash,
    ],
  );
}

/** A unique violation on (exercise, seq) means another isolate already wrote that position. */
export function isChainCollision(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "23505") return true;
  return typeof message === "string" && /odin_audit_chain_unique|duplicate key/i.test(message);
}

/** Forget the cached head so the next read comes from the database. */
function dropHead(exercise: ScenarioId): void {
  const s = state();
  s.heads.delete(exercise);
  s.loaded.delete(exercise);
}

async function appendOnce(input: AuditInput): Promise<AuditEntry> {
  const s = state();
  const head = await loadHead(input.exercise);
  const base = { ...input, seq: head.seq + 1, prev: head.hash };
  const entry: AuditEntry = { ...base, hash: await hashEntry(base) };
  if (auditWriterForTest || canPersist()) await persist(entry);
  s.heads.set(input.exercise, { seq: entry.seq, hash: entry.hash });
  const list = s.memory.get(input.exercise) ?? [];
  list.push(entry);
  if (list.length > AUDIT_MEMORY_LIMIT) list.splice(0, list.length - AUDIT_MEMORY_LIMIT);
  s.memory.set(input.exercise, list);
  return entry;
}

async function appendWithRetry(input: AuditInput): Promise<AuditEntry> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await appendOnce(input);
    } catch (error) {
      // Re-read the head from the database and try the next free position.
      // Any other failure, or running out of attempts, fails closed.
      if (!isChainCollision(error) || attempt >= MAX_APPEND_ATTEMPTS) throw error;
      dropHead(input.exercise);
    }
  }
}

/**
 * Append one entry to the exercise's chain. Awaited, and it throws when a
 * configured database refuses the write, so a gated action is never applied
 * without its record (fail closed). Appends for one exercise run one at a time.
 */
export async function recordAudit(input: AuditInput): Promise<AuditEntry> {
  const s = state();
  const previous = s.queues.get(input.exercise) ?? Promise.resolve();
  const run = previous.then(
    () => appendWithRetry(input),
    () => appendWithRetry(input),
  );
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  s.queues.set(input.exercise, settled);
  return run;
}

/** Newest-last trail for an exercise. Commander only: entries name people. */
export async function auditTrail(exercise: ScenarioId, actor: Actor): Promise<AuditEntry[]> {
  if (actor.role !== "commander") {
    throw new Error("Commander clearance required. The trail was not returned.");
  }
  if (canPersist()) {
    const { getSql } = await import("../db.ts");
    const sql = await getSql();
    const rows = await sql.query<AuditEntry>(
      `select seq, at, exercise, subject, role, action, outcome, tick, detail, prev, hash
         from odin_daemon.odin_audit where exercise = $1 order by seq desc limit $2`,
      [exercise, AUDIT_MEMORY_LIMIT],
    );
    return rows.map((r) => ({ ...r, seq: Number(r.seq), tick: Number(r.tick) })).reverse();
  }
  return [...(state().memory.get(exercise) ?? [])];
}

/** Test seam: forget the in-memory chain. */
export function resetAuditMemory(): void {
  g.__odinAudit__ = undefined;
}
