/**
 * inf512-v1 encryption at rest for the daemon exercise picture.
 *
 * The whole world state this server persists lives in one column
 * (`odin_daemon.daemon_exercise.world`, a JSON text column in Supabase
 * Postgres / local PGLite). It is sealed as an INF5 AES-256-GCM envelope
 * before it touches the database and opened again on read, so rows at rest are
 * ciphertext. "512-bit key material": the master key is 64 bytes, HKDF-SHA-512
 * derives each envelope's subkey — there is no such thing as "AES-512".
 *
 * Master key: `INF512_MASTER_KEY` — exactly 64 random bytes as 128 hex chars
 * (or base64). Generate once per deployment, e.g.
 * `node -e 'console.log(require("crypto").randomBytes(64).toString("hex"))'`,
 * then `npx wrangler secret put INF512_MASTER_KEY`. One key per product here;
 * never commit it.
 *
 * Fallback (deliberate, work definition non-negotiable): with no configured
 * key, storage is plaintext JSON exactly as before and one warning is logged
 * per process. Migration of legacy plaintext rows happens transparently on
 * read/write below; nothing needs a data backfill.
 */

import {
  Inf5Error,
  infoString,
} from "../../../third_party/inf512-v1/index.ts";
import {
  openGcm,
  sealGcm,
} from "../../../third_party/inf512-v1/web.ts";

const LOG = "[inf512]";

export const MASTER_KEY_ENV = "INF512_MASTER_KEY";

/** Purpose component of the info string; ids bind individual exercise rows. */
const PRODUCT = "odin-daemon";
const PURPOSE = "exercise-world";

interface MasterKeyCache {
  raw: string;
  key: Uint8Array;
}

/** Cached parse of the configured master key. */
let cached: MasterKeyCache | null | undefined;

function decodeMasterKey(raw: string): Uint8Array | null {
  const trimmed = raw.trim();
  let bytes: Uint8Array | null = null;
  if (/^[0-9a-fA-F]{128}$/.test(trimmed)) {
    bytes = new Uint8Array(64);
    for (let i = 0; i < 64; i += 1) {
      bytes[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    }
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length % 4 === 0) {
    try {
      const decoded = Buffer.from(trimmed, "base64");
      if (decoded.length === 64) bytes = new Uint8Array(decoded);
    } catch {
      // fall through to the length check below
    }
  }
  if (!bytes || bytes.length !== 64) return null;
  return bytes;
}

/**
 * The 64-byte master key, or `null` when none is configured. A malformed value
 * warns once and counts as unset (plaintext fallback) rather than crashing
 * persistence.
 */
export function masterKey(): Uint8Array | null {
  if (cached) return cached.key;
  const raw = typeof process !== "undefined" ? process.env[MASTER_KEY_ENV] : undefined;
  if (!raw || !raw.trim()) {
    console.warn(
      `${LOG} ${MASTER_KEY_ENV} not set — the exercise picture is stored unencrypted`,
    );
    cached = null;
    return null;
  }
  const key = decodeMasterKey(raw);
  if (!key) {
    console.error(
      `${LOG} ${MASTER_KEY_ENV} is set but not 64 bytes as hex/base64 — treating as unset`,
    );
    cached = null;
    return null;
  }
  cached = { raw, key };
  return key;
}

/** Test hook: drop the memoized key so a new env value takes effect. */
export function resetMasterKeyCache(): void {
  cached = undefined;
}

/** Info string for one exercise row; binds the row id into the subkey derivation. */
export function worldInfo(id: string): string {
  return infoString(PRODUCT, PURPOSE, id);
}

export class WorldCodecError extends Error {}

function toWorldCodecError(err: unknown): WorldCodecError {
  if (err instanceof Inf5Error) return new WorldCodecError(`inf512: ${err.message}`);
  return new WorldCodecError(`inf512: ${(err as Error)?.message ?? String(err)}`);
}

/**
 * Serialize + seal the world to what goes into the `world` column.
 * Throws on a missing/unusable master key — callers gate on `masterKey()`
 * first when they want the plaintext fallback instead.
 */
export async function sealWorld(id: string, worldJson: string): Promise<string> {
  const master = masterKey();
  if (!master) throw new WorldCodecError(`${MASTER_KEY_ENV} is not configured`);
  try {
    const envBytes = await sealGcm(master, worldInfo(id), Buffer.from(worldJson, "utf8"));
    return Buffer.from(envBytes).toString("base64");
  } catch (err) {
    throw toWorldCodecError(err);
  }
}

/**
 * Open a stored `world` column value back to world JSON.
 * Throws `WorldCodecError` on tamper, wrong key, or wrong id binding — the
 * caller treats that like any other unreadable row.
 */
export async function openWorld(id: string, stored: string): Promise<string> {
  const master = masterKey();
  if (!master) throw new WorldCodecError(`${MASTER_KEY_ENV} is not configured`);
  try {
    const envBytes = new Uint8Array(Buffer.from(stored, "base64"));
    const pt = await openGcm(master, worldInfo(id), envBytes);
    return Buffer.from(pt).toString("utf8");
  } catch (err) {
    throw toWorldCodecError(err);
  }
}

/** True when the stored value carries an INF5 header (already migrated). */
export function isInf5Envelope(stored: string): boolean {
  try {
    const b = Buffer.from(stored, "base64");
    return (
      b.length >= 8 &&
      b[0] === 0x49 &&
      b[1] === 0x4e &&
      b[2] === 0x46 &&
      b[3] === 0x35 && // "INF5"
      b[4] === 0x01 &&
      (b[5] === 0x01 || b[5] === 0x02)
    );
  } catch {
    return false;
  }
}
