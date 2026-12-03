# ODIN° DAEMON — MIL backend progress

Branch `feat/odin-daemon-mil-backend-12h`. Scope: backends only (`server/`, `supabase/`, the per-model backends in `src/lib/odin/`, `wrangler.jsonc`). The UI in `src/` changes only where a backend contract forces it.

Standing constraints kept: tabletop simulation, a person approves every engagement, ROE HOLD blocks resolution, CONJURE stays advisory, no language model in the decision path, no analytics or ads, sign-in via Cumulus ID only (no Amazon Cognito).

## Done

- **Role from identity, not from the request.** `identity.ts` and `identity.server.ts` verify a Cumulus ID bearer token (issuer, audience, expiry, subject; EdDSA/ES256/RS256 only). Commander and analyst come from server-side subject allowlists. Body and query `role` fields are ignored.
- **`rpc.ts` fixed.** Unknown roles used to default to `commander`. Now every server function takes the role from the live request.
- **Audit trail.** `audit.ts` (hash chain, verifier) and `audit.server.ts` (persistence, commander-only read). Gated commands are recorded before the engine applies them, and the write fails closed when the database refuses it. Refused attempts are recorded. Migration `20261203000000_odin_audit.sql` adds `odin_daemon.odin_audit` (RLS on, no Data API grants).
- **Route `GET /api/odin/audit`** (commander only).
- **Hardening.** Bodies over 16 KiB are refused (413). 500 responses no longer leak internal messages. Errors for refused commands return 403 with the caller's role.
- **Approval lapse.** An approval unresolved for 90 ticks lapses (`APPROVAL_TTL_TICKS`), even under HOLD, and the shooter drops its intercept task. Previously such an approval blocked the track forever.
- **Lint fix** in `app-data/client.server.ts` (empty catch), which had failed `npm run lint` before this work.
- **Long-run engine test.** 400 ticks in each scenario and three seeds, with approvals, denials, ROE changes, launches and adoptions. The picture never holds a NaN or infinite number.
- **Tests.** Token rules, role boundaries over HTTP, audit chain tampering, refused and accepted command audit, approval lapse, windowed trails, refused reset, malformed bodies. `npm test` runs 117 cases.

- **Audit appends are serialized per exercise.** Concurrent gated commands in one isolate used to claim the same `seq` and fork the chain (reproduced by `audit.test.ts`). Appends now queue, and a `(exercise, seq)` collision with another isolate re-reads the head and retries up to three times, then fails closed. `GET /api/odin/audit` reports `chainVerified`.

- **Refused saves fail closed.** A gated command whose world save is refused is dropped and the request fails. Audit comes before the engine, so the `accepted` entry is already in the chain; each refused command then gets a `denied` entry with detail `not persisted; cancels accepted seq N` that names the entry it cancels. The chain is append-only, so both stay and read together.
- **Request bodies are capped while streaming** (16 KiB, chunked included). `GET /api/odin/audit` is tested over HTTP.
- **Audit window verifies (bug fix).** The trail endpoint returns the newest 200 entries. A window that starts after seq 1 was always reported as `chainVerified: false`, so every exercise past 200 entries looked tampered. The window now anchors on its first `prev`, the response carries `truncated`, and a test covers a 250-entry trail plus a forged row inside it.
- **Reset fails closed (bug fix).** A reset the database refuses is no longer reported as accepted. The picture stays as it was, and a denied entry cancels the accepted one. A new exercise is created through the same slot path as every other read, so a refused first reset cannot leave an unsaved world in memory.
- **The trail says "accepted" only for commands the engine applies.** An approve for an unknown or already-resolved shot, a launch of an asset that is not docked, or an adopt of an unknown course of action used to be recorded as accepted and then silently ignored. These are now `denied` with `ignored: <reason>`. The check runs against the picture the command will be applied to.
- **Periodic saves cannot be skipped by a jump.** An uncommanded clock was saved only when the tick was a multiple of 5. A 12-step request could pass every mark and leave the stored picture behind. The save now fires whenever the clock crosses a mark.
- **Refused saves return 503.** A command or reset the database refuses used to come back as a generic 500. It now returns 503 with the message "The command was not saved. The picture was not changed.", so the client knows it can retry and nothing changed.
- **One command parser.** `commands.ts` holds the only parser for client commands, used by the HTTP route and the console server functions (`rpc.ts`). Each command is rebuilt from its own fields, so extra keys never reach the engine or the audit trail. The two copies had drifted in how they sliced the list.
- **Malformed bodies are refused with 400.** Invalid JSON or a non-object JSON value used to read as an empty step, so a garbled request could still advance the clock. An empty body is still an empty object.
- **Responses are uncacheable and name the token they vary on (3 Dec 2026).** Every response is `Cache-Control: no-store` with `Vary: Authorization` and `nosniff`, so a shared cache cannot hand a commander's picture to an observer.
- **Unknown exercises are refused (3 Dec 2026).** An unknown `exercise` on picture, audit, step or reset used to fall back to `hearth`, so a reset with a typo wiped the default exercise. It is now `400` and changes nothing. An absent exercise still means `hearth`.
- **The audit table is append-only in the database (3 Dec 2026).** The hash chain shows an edit, but the Worker's role could still rewrite a row. `20261203000000_odin_audit.sql` now adds triggers that refuse UPDATE, DELETE and TRUNCATE. `audit.migration.test.ts` applies the real migrations to PGLite and checks each refusal. Still unapplied to any live project.
- **A failed read no longer resets the exercise (3 Dec 2026, data-loss bug).** `readDb` swallowed database errors and returned "no row", so the next request seeded a fresh world and the write overwrote the stored picture. A failed read now returns 503 ("could not be read. Nothing was changed. Retry."), and a stored row that does not parse is refused, not replaced. `service.read.test.ts` covers both.
- **CI workflow** (`.github/workflows/ci.yml`) runs typecheck, lint, test and build on every push and PR. Auto deploy waits on it. Open as PR #9 for review; not merged.

- **Production dependencies audit clean (3 Dec 2026).** `npm audit --omit=dev` reported a high-severity `ws` memory-exhaustion DoS through the Cloudflare tooling. An override pins `ws` to 8.23.1 (the patched line) without a breaking wrangler upgrade; `npm audit --omit=dev` now reports 0. The remaining advisories are in dev-only tooling (wrangler and env-runner) and need the breaking `npm audit fix --force`, so they are left for a deliberate upgrade.
- **The step loop needs no audit entries of its own (3 Dec 2026).** The engine has no clock, `Math.random` or other hidden input: the seed and the world's own `rng` decide every tick. Each accepted command is in the trail with the tick it was applied at, so the trail plus the seed rebuilds the picture. `replay.test.ts` drives 60 mixed batches in each exercise on three seeds, keeps only what the trail would hold, replays it from a fresh world, and requires the same picture. Auditing every uncommanded step would add a row per observer request for no new information, so it is not done. CONJURE stays advisory by test too: its forecasts use their own seeded generator and no code path reads them, and blanking them before every tick leaves the picture identical. The anonymous-clock question stays open (see below) because it is about who may advance time, not what is recorded.
- **An audit the database refuses fails closed as a 503 (3 Dec 2026, bug fix).** Audit writes used to surface a raw database error, which the HTTP layer answered as a generic 500. The README contract says a refused write is a 503 with nothing changed. Every audit write in `service.server.ts` now goes through `audited()`, which turns a refusal into the same "not saved" 503. If the refusal comes part-way through a request, the commands already recorded as accepted are cancelled on the trail with a denied entry ("not applied; cancels accepted seq N"), best effort, and the request is refused. `audit.server.ts` gains a test seam; two new HTTP tests cover a refused audit write and a refusal part-way through.
- **Airframe sensing is a bounded probability (3 Dec 2026, bug fix).** Several `sense()` functions returned negative probabilities beyond their sensor span. Each now clamps to [0, 1]. `models/contract.test.ts` checks registration, documented ranges, bounded sensing at every range, finite waypoints and that a launch does not share the home object.

## Open, needs a person

- **Cumulus ID issuer and key set checked live (3 Dec 2026).** The realm is `https://id.cumuluscloud.app/realms/cumulus` and its keys sit at `/protocol/openid-connect/certs` (one ES256 key). The defaults now point there; the old bare host would have refused every real token. Still open: `ODIN_AUDIENCE` must match the audience the realm puts in odin-daemon's tokens, which needs a Cumulus ID client setting from a person.
- **Live UI sign-in is not built.** Commander actions now need a Cumulus ID token. The UI has no Cumulus ID sign-in yet, so it cannot approve or launch until that lands.
- **Observer stays anonymous.** The picture is readable without sign-in. Decide whether the whole picture should require sign-in.
- **Existing `src/lib/auth/` (Better Auth, Grok gate) is still in the tree.** It is off by default, but it is a second sign-in path that breaks the Cumulus-only rule. Removing it touches shared auth code, so it is left for a separate change.
- **Anonymous clock.** Observers can advance the shared clock with `POST /api/odin/step`, and every fifth tick writes to the shared Supabase project. Decide whether that stays (as documented) or moves to analyst and up.
- **Auto-deploy workflow.** `.github/workflows/auto-deploy.yml` deploys to production every 30 minutes once `CLOUDFLARE_API_TOKEN` is set, and its jobs run on `ubuntu-latest` rather than the `CI_RUNNER` route. Not changed here: it is a deploy path and needs a decision.
- **Supabase migrations not applied.** `20261203000000_odin_audit.sql` (with the append-only triggers) is written, not pushed to any project. Apply it with `npm run db:push` after review.

## Not started

Both items below need design work, so they are not started in this branch.

- Cross-isolate chain heads: a collision is now retried (see Done), but each isolate still caches its head between writes. A fully serialized writer (advisory lock or a single writer Durable Object) would remove the retry path entirely.
