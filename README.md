# ODIN° DAEMON

Tabletop simulation of the ODIN° DAEMON airframes. Each model has its own backend. A person approves every engagement. ROE HOLD blocks resolution.

CONJURE rehearses each plan against a synthetic room (partner unit, oversight, affected community, liaison). The forecast is advisory. It does not clear a shot. The procedural crowd is a bounded-confidence model. No language model.

```bash
npm install
npm run dev
```

The server owns the picture. The client sends a role and commands, never a world.

| Method | Path                                              |                                           |
| ------ | ------------------------------------------------- | ----------------------------------------- |
| GET    | `/api/odin/health`                                |                                           |
| GET    | `/api/odin/contract`                              | public: `apiVersion`, routes, limits, exercises (no identity, no secret) |
| GET    | `/api/odin/picture?exercise=hearth&role=observer` |                                           |
| POST   | `/api/odin/step`                                  | `{ exercise, role, steps, commands }`     |
| POST   | `/api/odin/reset`                                 | `{ scenario, seed }` commander only       |
| GET    | `/api/odin/audit?exercise=hearth&before=<seq>&limit=<n>` | commander only; `chainVerified`, `truncated`, `nextBefore` (newest 200 entries by default; `before` walks back, `limit` is 1 to 200) |

Observer and analyst can watch the clock. Approve, deny, ROE, launch, and adopt require commander.

Status codes: `400` for a body that is not a JSON object, an unknown `exercise` (`hearth`, `harbor`, `gallery`; an absent one means `hearth`), an audit `before` that is not a sequence number above 0 or a `limit` outside 1 to 200, or more than 8 `commands` in one request (refused whole, so nothing is applied or recorded; split the batch), or a `commands` value that is not a list or holds an item that is not one of the four command shapes (refused whole for the same reason, so a typo'd approval is never silently dropped), `403` for a gated command or audit read without commander clearance, `413` for a body over 16 KiB, `503` when a configured database refuses a save or cannot read the stored picture (the picture did not change, so retry), and `500` for anything else (no internal detail is returned).

### Who is calling

The role is never read from the body or the query string. Request bodies are capped at 16 KiB, including chunked bodies, which are cut off as they stream in. The caller sends a Cumulus ID access token as `Authorization: Bearer <token>`. The server checks it against the Cumulus ID issuer's public keys (issuer and audience checked, expiry required) and maps the subject to a role through server-side allowlists. Without a valid token the caller is an anonymous observer, which can read the picture and nothing else. With no commander allowlist set, nobody can command.

Each gated command is written to a hash-chained audit trail before it reaches the engine. Refused attempts are recorded as well. An approval that waits more than 90 simulated seconds unresolved lapses, and a person must approve it again. ROE HOLD still blocks every resolution.

## PX4 / MAVLink

PX4-Autopilot is an external dependency (BSD-3-Clause, not vendored). After each step the server can repeat the tabletop's flight tasks to a PX4 SITL over MAVLink 2. An intercept is sent toward a track only when that engagement is already approved and ROE is not HOLD. Inbound MAVLink cannot approve, deny, or resolve a shot. Details, the SITL ports, and the license note are in [docs/px4.md](docs/px4.md).

| Name             | Required | What it is                                                                                      |
| ---------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `PX4_SITL_ADDR`  | no       | Where to send guidance, `host:port`. Unset disables the bridge.                                 |
| `PX4_SITL_BIND`  | no       | Local UDP bind. Defaults to `0.0.0.0:14540`.                                                    |
| `PX4_SITL_SYSID` | no       | Which planned vehicle to send. Defaults to `1` (AZRAIL-1 in the stock scenarios).               |
| `PX4_SITL_ARM`   | no       | `1` sends an arm command for airborne guidance. Off by default. Does not approve an engagement. |

## Hosting: Cloudflare Workers

The app is TanStack Start built by Nitro's `cloudflare_module` preset. `npm run build` writes the Worker to `.output/server` and static assets to `.output/public`, and generates `.output/server/wrangler.json` from the root `wrangler.jsonc`.

```bash
npm run build
npx wrangler dev          # local Workers runtime on the built output
npm run deploy:preview    # build, then upload a preview version (does not go live)
npm run deploy            # production deploy, which needs sign-off first
```

## Database: Supabase

Data lives in the shared **Infinitum Corp** Supabase project (ref `ivqiskeziohbbtkcvlun`) in the `odin_daemon` schema. RLS is on and there are no policies, so the anon and authenticated keys can't reach these tables. Only the Worker can, over `DATABASE_URL`. The browser gets no database key at all.

- Migrations are in `supabase/migrations/`. Apply them with `npm run db:push` (`supabase db push`, after `supabase link --project-ref ivqiskeziohbbtkcvlun`). Because the project is shared, the CLI may report migration versions that other products pushed. If it does, apply the file in the SQL editor or with `psql "$DATABASE_URL" -f <file>`. Don't use `npm run db:migrate` against the shared project: it keeps its own `public._migrations` table, which every product would share.
- Without `DATABASE_URL`, local dev runs on embedded PGLite and applies the same migrations on startup.

## Environment variables

Set these with `npx wrangler secret put <NAME>` (or in the Cloudflare dashboard). Never commit them.

| Name                                                         | Required                     | What it is                                                                                                                                                                                        |
| ------------------------------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                               | for persistence              | Supabase Postgres connection string through the **transaction pooler** (port 6543) for the Infinitum Corp project. Secret. Without it, the exercise picture is kept in memory per Worker isolate. |
| `GROK_PROJECT_ID`, `GROK_GATE_ORIGIN`                        | no                           | Grok App Builder gate. Leave unset outside Grok-hosted deploys.                                                                                                                                   |
| `INFINITUM_GEO_ENABLED`                                      | no                           | Geo routing. Unset follows the saved toggle, which defaults to off. `1`, `true`, `on`, or `yes` forces it on. Any other value forces it off.                                                      |
| `INFINITUM_GEO_DIR`                                          | no                           | Where `geoip.dat`, `geosite.dat`, and `settings.json` live. Defaults to `data/geo/`.                                                                                                              |
| `ODIN_COMMANDER_SUBJECTS`                                    | for commanders               | Comma-separated Cumulus ID subjects (`sub`) that get the commander role. Not secret, but keep it out of public logs. Unset means nobody can command.                                               |
| `ODIN_ANALYST_SUBJECTS`                                      | no                           | Comma-separated Cumulus ID subjects that get the analyst role.                                                                                                                                    |
| `CUMULUS_ID_ISSUER`                                          | no                           | Token issuer (`iss`). Defaults to `https://id.cumuluscloud.app/realms/cumulus`, the live realm.                                                                                                   |
| `CUMULUS_ID_JWKS_URL`                                        | no                           | Public key set for token checks. Defaults to `<issuer>/protocol/openid-connect/certs` (the realm's keys, checked live: one ES256 key).                                                             |
| `ODIN_AUDIENCE`                                              | no                           | Expected `aud` claim. Defaults to `odin-daemon`.                                                                                                                                                  |
| `VITE_CUMULUS_CLIENT_ID`, `VITE_CUMULUS_ISSUER` | for browser sign-in | Public Cumulus ID client for the console (no secret). Without the client id the console has no sign-in buttons and stays read-only. The issuer defaults to the live realm. |
| `PX4_SITL_ADDR`                                              | no                           | PX4 SITL UDP target, `host:port`. Unset leaves the MAVLink bridge off. See [docs/px4.md](docs/px4.md).                                                                                            |
| `PX4_SITL_BIND`                                              | no                           | Local UDP bind for SITL telemetry. Defaults to `0.0.0.0:14540`.                                                                                                                                   |
| `PX4_SITL_SYSID`                                             | no                           | Vehicle system id to command. Defaults to `1`.                                                                                                                                                    |
| `PX4_SITL_ARM`                                               | no                           | `1`, `true`, `on`, or `yes` sends arm for airborne guidance. Off by default. Not an engagement approval.                                                                                          |

## Geo datasets

Country and site lists are optional. While geo routing is off, the exercise picture and the API bodies stay as they are.

The lists are the v2fly releases pinned in `geo/geo-dat.lock.json`. The binaries are downloaded, checksum-checked, and gitignored.

```bash
npm run geo:fetch
npm run geo:routing -- --geo-routing=on
npm run geo:routing -- --geo-routing=off
```

The console header has the same toggle. Attribution is in `THIRD_PARTY_NOTICES.md`.
