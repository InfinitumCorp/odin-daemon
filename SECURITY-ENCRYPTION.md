# Security: encryption at rest (inf512-v1)

**There is no "AES-512".** This repo uses **inf512-v1** — *512-bit key material*:
a 64-byte master key, AES-256-GCM (envelope alg 1), HKDF-SHA-512 subkeys, HMAC-SHA-512.
The frozen envelope format and cross-language vectors come from
[`InfinitumCorp/infinitum-crypto`](https://github.com/InfinitumCorp/infinitum-crypto)
(branch `feat/inf512-v1`), vendored **unmodified** into
`third_party/inf512-v1/` (see `third_party/UPSTREAM.md` for the upstream commit
and the one mechanical deviation: `.ts` import specifiers so the code runs under
this repo's `node --experimental-strip-types` toolchain).

## What is covered

| Data | Where | Protection |
|---|---|---|
| Exercise picture (the full serialized world state) | `odin_daemon.daemon_exercise.world` column (Supabase Postgres in production, embedded PGLite in preview) | AES-256-GCM envelope (`INF5\|1\|1\|1\|0` header, 32-byte salt, 12-byte nonce, 16-byte tag), sealed before insert/update, opened on read |

Integration lives in `src/lib/odin/at-rest.server.ts`
(`sealWorld` / `openWorld` / `masterKey`), wired into the existing read/write
path of `src/lib/odin/service.server.ts`. Every envelope's subkey is derived as
`HKDF-SHA-512(master, salt, info)` with
`info = "inf512-v1|odin-daemon|exercise-world|<row id>"`, so each exercise row's
key material is bound to its id. AAD covers the 8-byte envelope header plus the
info string. Tests: `src/lib/odin/at-rest.test.ts` — known-answer vectors from
the shared vector file, round-trip through the codec, tamper (one flipped byte
must fail to open), wrong key, wrong id binding, legacy migration, and
node-crypto ↔ WebCrypto envelope parity.

## Master key

- Read once per process from `INF512_MASTER_KEY`: exactly 64 random bytes,
  128 hex chars or base64. Generate with
  `node -e 'console.log(require("crypto").randomBytes(64).toString("hex"))'`
  and set it with `npx wrangler secret put INF512_MASTER_KEY`.
  **Never commit it.**
- One key per deployment for this product. Rotation: set a new
  `INF512_MASTER_KEY`; rows written after that use the new key, and any row
  still readable can be re-sealed by reading + writing it back (each read path
  opens with whatever key is configured at read time). Old envelopes written
  under a retired key become unreadable once it is gone — re-seal before
  retiring.
- Envelope subkeys are per-envelope (fresh random salt on every seal), so
  rotation and nonce-reuse limits stay per-envelope rather than global.

## Migration

Legacy plaintext JSON rows are detected by header check
(`isInf5Envelope`) on read and migrate transparently:

- Reading a legacy row: parsed exactly as before (plaintext path).
- The next write of an exercise seals it as INF5. No data backfill needed.
- An INF5 envelope stored while a master key **was** configured, then read
  later with no key configured, cannot be opened (ciphertext without a key) —
  the daemon logs an error and rebuilds the picture in memory, reseeding from
  the scenario default, exactly as it does today for any unreadable row.
  Setting the key again restores access.

## Fallback when no master key is configured

Behavior is unchanged: storage stays plaintext JSON (exactly what previous
builds wrote) and one warning is logged per process. Nothing refuses to start;
no data becomes unreadable because the key is absent — except pre-existing INF5
rows as described above.

## What is deliberately NOT covered

- **Transport**: TLS terminates upstream (Cloudflare); this repo adds nothing.
- **Searchable/indexed fields**: the row `id` stays in the clear (primary key),
  and `updated_at` timestamps leak write cadence. Only the world payload is
  encrypted; you cannot query encrypted content — reads deserialize whole rows.
- **Better Auth tables** (`supabase/migrations/auth/*.sql`, opt-in) and their
  session/token columns are third-party schema managed by Better Auth, not
  wrapped here.
- **Geo config** (`data/geo/settings.json`): a public routing boolean, not
  sensitive; left in clear text deliberately. Geo datasets (geoip/geosite) are
  public third-party data.
- **Browser state**: `sessionStorage` bearer token in the connector flow is
  client-side session state, not server-at-rest data.
- **XTS / file-level encryption**: inf512-v1 defines XTS+HMAC for files and
  volumes, but this product persists no files or local DBs on disk from the
  app itself — everything goes through Postgres/PGLite over GCM. Workers have
  no XTS primitive; none is faked. The vendored `node.ts` XTS code exists only
  to keep vectors meaningful and is exercised by tests.
- **Keys inside a compromised running process**, secrets logged by other
  subsystems, and Supabase-side backups/DAM are out of scope of this change.

Not FIPS validated. The reference library's Argon2id password-to-master path is
not used here (no passwords are turned into master keys in this product).
