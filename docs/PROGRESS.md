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
- **Cold-start race no longer drops a step (3 Dec 2026, bug fix).** Two requests that opened the same new exercise at once both missed the cache during the database read, and the second replaced the first's slot, so an applied step vanished from the picture. `slotFor` now re-checks the cache after the read, with no await between the check and the set. `service.read.test.ts` reproduces the lost step (tick 0 instead of 3) and passes with the fix.
- **A batch over the command cap is refused, not cut (3 Dec 2026, audit gap).** Commands past the 8th were silently dropped, so a commander's later approval was neither applied nor recorded. A step request with more than 8 `commands` now gets a 400 before anything changes (HTTP and the console server function alike). `commandsOf` still never returns more than 8.
- **A reset is audited in the order the picture applies it (3 Dec 2026, audit gap).** The reset's accepted entry was written before the reset joined the exercise queue, so a step already queued ahead of it could be applied first yet recorded after it. The entry is now written inside the queue. `service.test.ts` queues a HOLD step behind a slow save and then a reset; it fails on the old order and passes now.
- **Every refused gated command gets its own trail entry (3 Dec 2026, audit gap).** A non-commander batch of several gated commands was recorded as one denied entry, so two refused approvals looked like one. The refusal now writes one denied entry per gated command before it fails. `service.test.ts` covers a batch of approve, deny and ROE.

- **The audit trail can be read past its newest window (3 Dec 2026, route gap).** `truncated` told a commander that older entries existed, but nothing could fetch them. `GET /api/odin/audit` now takes `before=<seq>` (exclusive) and `limit=<1..200>`, and returns `nextBefore`, the value to pass as `before` for the next older window. Each page is verified on its own: its first `prev` anchors it, so a page that starts past seq 1 checks out without the entries above it. A malformed `before` or `limit` is refused with 400 and changes nothing. `http.test.ts` pages a 121-entry trail with no gaps and checks six malformed queries.
- **Auto deploy routes its Linux jobs through `CI_RUNNER` (3 Dec 2026).** Both jobs in `auto-deploy.yml` now use `runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}`, the same routing as CI. With the variable unset, nothing changes. This is only the runner choice; the deploy gate and the production environment are untouched.

- **Console functions refuse unknown exercises too (3 Dec 2026, bug fix).** The HTTP route refused a typo'd exercise, but the console server functions in `rpc.ts` still mapped any unknown name to `hearth`. A reset typed as `harbour` wiped the default exercise, and a step meant for `harbor` landed on `hearth`. The check now lives in `exercise.ts` (`requestedExercise`) and `rpc-input.ts` (`parseStepInput`, `parseResetInput`), shared by HTTP and the console functions. `exercise.test.ts` covers refusal, defaults, step clamping (NaN and infinity count as 1) and over-long command batches.

- **Request rate limits (3 Dec 2026).** `rate-limit.ts` keeps a fixed window per caller and per request class: reads 300/min, audit reads 60/min, writes (step and reset) 180/min. A caller is its verified Cumulus ID subject, or else the `cf-connecting-ip` address Cloudflare sets. Over the limit the HTTP route answers 429 with `Retry-After` before any body is read or state is touched, and the console server functions throw the same refusal. The counters are per isolate, so this is a soft guard; the global control is a Cloudflare rate-limiting rule to set in the dashboard. `rate-limit.test.ts` covers windows, separate classes, the caller key and the memory cap.

## Open, needs a person

- **Cumulus ID issuer and key set checked live (3 Dec 2026).** The realm is `https://id.cumuluscloud.app/realms/cumulus` and its keys sit at `/protocol/openid-connect/certs` (one ES256 key). The defaults now point there; the old bare host would have refused every real token. Still open: `ODIN_AUDIENCE` must match the audience the realm puts in odin-daemon's tokens, which needs a Cumulus ID client setting from a person.
- **Live UI sign-in is not built.** Commander actions now need a Cumulus ID token. The UI has no Cumulus ID sign-in yet, so it cannot approve or launch until that lands.
- **Observer stays anonymous.** The picture is readable without sign-in. Decide whether the whole picture should require sign-in.
- **Existing `src/lib/auth/` (Better Auth, Grok gate) is still in the tree.** It is off by default, but it is a second sign-in path that breaks the Cumulus-only rule. Removing it touches shared auth code, so it is left for a separate change.
- **Anonymous clock.** Observers can advance the shared clock with `POST /api/odin/step`, and every fifth tick writes to the shared Supabase project. Decide whether that stays (as documented) or moves to analyst and up.
- **Auto-deploy workflow.** `.github/workflows/auto-deploy.yml` deploys to production every 30 minutes once `CLOUDFLARE_API_TOKEN` is set, and its jobs run on `ubuntu-latest` rather than the `CI_RUNNER` route. Not changed here: it is a deploy path and needs a decision.
- **Anonymous refused attempts write to the append-only trail (3 Dec 2026).** Any caller with no token can send up to 8 gated commands per request, and each one is recorded as a `denied` entry. The trail is append-only (triggers refuse UPDATE and DELETE), so that flood cannot be cleaned up and it grows the shared Supabase table with every request. Options: keep it as documented, aggregate repeated anonymous refusals into one entry per request, or record anonymous refusals in memory only. Decision needed; the contract in the README says refused attempts are recorded.
- **The Grok injector loads a third-party script into every page (3 Dec 2026).** `server/middleware/grok-pwa.ts` and `grokPwaPlugin()` inject `https://grok.com/grok-app-builder/extensions.js` and a "Created with Grok" pill into every HTML response. The workspace contract says keep it, but this is a military product and a third-party script on every page sits badly with the MIL rules. Decide whether MIL builds keep it. Not changed here.
- **Supabase migrations not applied.** `20261203000000_odin_audit.sql` (with the append-only triggers) is written, not pushed to any project. Apply it with `npm run db:push` after review.

- **Template script tests run on the explicit list that passes on a clean checkout (3 Dec 2026, CI fix).** `npm test` used the glob `scripts/**/*.test.mjs`, which ran zero script tests on Windows and failed 26 cases on the Linux runner. Five files depend on the Grok App Builder sandbox, which is gitignored and absent from a clean checkout: `scripts/brand-check.test.mjs` (reads `.grok/skills/og`), `scripts/grok-pwa-plugin.test.mjs` (platform injector fixtures), `scripts/check-auth-invariant.test.mjs` (reads `.grok/app-env.json`), `scripts/with-app-env.test.mjs` (reads `.grok/app-env.json`, and one case needs symlink rights on Windows), and `scripts/write-atomic.test.mjs` (scans `.grok/skills/og/references`). They are excluded from `npm test` and should be run in the Grok sandbox where `.grok/` exists. The other six script test files and all 175 product tests run in `npm test`.
- **Auth default is on when `VITE_AUTH_ENABLED` is unset (3 Dec 2026, finding, not changed).** `src/lib/auth/client.ts`, `gate-identity.server.ts` and `scripts/check-auth-invariant.mjs` treat an absent value as enabled (`!== "false"`). The README says Better Auth is off by default. On a clean build with no `.grok/app-env.json`, the Grok sign-in path turns on and the client shows sign-in UI. The shipped sandbox file sets it to `false`, so the tests that encode this behaviour only pass there. The fix is a decision: change the default to off, or commit an explicit build-time setting for this product. Queued for William.

## Not started

Both items below need design work, so they are not started in this branch.

- Cross-isolate chain heads: a collision is now retried (see Done), but each isolate still caches its head between writes. A fully serialized writer (advisory lock or a single writer Durable Object) would remove the retry path entirely.

## Ship checklist (3 Dec 2026)

Release notes are in `RELEASE-NOTES.md`.

**Verified on this branch (local, Windows, Node 22 via the worktree's node_modules):**
- `npm run typecheck`: pass.
- `npm run lint`: pass.
- `npm test`: 175 of 175 pass.
- `npm run build`: pass (Worker bundle and static assets generated).
- `npm audit --omit=dev`: 0 vulnerabilities.

**Still to verify:**
- Clean checkout install (`npm ci` from a fresh clone) and CI on the pushed branch. CI runs typecheck, lint, test and build on every push and PR.
- Applying `20261203000000_odin_audit.sql` to a database (PGLite test passes; the live project is untouched).

**Needs William (cannot be done from the repo):**
- Merge PR #9 (CI) and PR #10 (feat/odin-mil-backend-12h to main). Not merged here.
- Set `ODIN_AUDIENCE` to this product's Cumulus ID client audience. Until it matches, real tokens are refused.
- Set `ODIN_COMMANDER_SUBJECTS` (and optionally `ODIN_ANALYST_SUBJECTS`). Unset means nobody can command.
- Add a Cloudflare Rate Limiting rule on `/api/odin/*` (the per-isolate limit is a soft guard only).
- Apply the audit migration to the Supabase project with `npm run db:push` after review.
- Decide the open items in "Open, needs a person" (Cumulus ID sign-in UI and its client ID, anonymous clock, Grok injector, Better Auth removal, auto-deploy runner and schedule).
- Secrets for deploy: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL`, `BETTER_AUTH_*` only if sign-in is turned on. None are in git.
- Deploy: not done. `npm run deploy` needs sign-off.

