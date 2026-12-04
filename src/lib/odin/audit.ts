import type { Role, ScenarioId } from "./types.ts";

/**
 * Audit entries are plain data. Each entry carries the SHA-256 of its own
 * content plus the hash of the previous entry for the same exercise, so an
 * edited or deleted row breaks the chain and `verifyAuditChain` reports it.
 */
export interface AuditInput {
  exercise: ScenarioId;
  subject: string | null;
  role: Role;
  action: string;
  outcome: "accepted" | "denied";
  tick: number;
  detail: string;
  at: string;
}

export interface AuditEntry extends AuditInput {
  seq: number;
  prev: string;
  hash: string;
}

export const GENESIS = "0".repeat(64);
export const AUDIT_MEMORY_LIMIT = 200;

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Canonical content hashed into an entry. Field order is fixed. */
export function canonical(entry: Omit<AuditEntry, "hash">): string {
  return JSON.stringify([
    entry.seq,
    entry.at,
    entry.exercise,
    entry.subject,
    entry.role,
    entry.action,
    entry.outcome,
    entry.tick,
    entry.detail,
    entry.prev,
  ]);
}

export async function hashEntry(entry: Omit<AuditEntry, "hash">): Promise<string> {
  return sha256Hex(canonical(entry));
}

/**
 * Re-derive every hash and check each `prev` link, for one exercise's entries in order.
 *
 * A trail is returned as a window of the newest AUDIT_MEMORY_LIMIT entries. When the
 * window starts after seq 1, its first `prev` is the only link to the older part, which
 * is not returned, so it is taken as the anchor. A window that starts at seq 1 must
 * anchor at GENESIS.
 */
export async function verifyAuditChain(entries: AuditEntry[]): Promise<boolean> {
  const first = entries[0];
  let prev = first && first.seq !== 1 ? first.prev : GENESIS;
  let seq = first?.seq ?? 1;
  for (const entry of entries) {
    if (entry.prev !== prev || entry.seq !== seq) return false;
    const { hash, ...rest } = entry;
    if ((await hashEntry(rest)) !== hash) return false;
    prev = hash;
    seq += 1;
  }
  return true;
}
