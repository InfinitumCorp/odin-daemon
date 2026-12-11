# Release notes: ODIN° DAEMON MIL backend

Branch `feat/odin-daemon-mil-backend-12h`. Tabletop simulation only. A person approves every engagement, ROE HOLD blocks resolution, CONJURE stays advisory, and no language model is in the decision path. No analytics, no ads, no commercial store work.

## Unreleased (3 Dec 2026)

### Security and privacy
- Role comes from a verified Cumulus ID token, never from the request body or query. Allowlists are server-side.
- Request bodies are capped at 16 KiB, including chunked bodies (413).
- Per-caller rate limits: reads 300/min, audit reads 60/min, writes 180/min. Over the limit: 429 with `Retry-After`. Counters are per isolate; a global Cloudflare rate-limiting rule is still to be set.
- Every response is `Cache-Control: no-store`, `Vary: Authorization`, `nosniff`.
- Internal error detail is never returned (500 is generic).
- Sign-in is off unless `VITE_AUTH_ENABLED` is exactly `"true"`. An unset variable used to turn on the Grok/Better Auth path, which on a clean checkout fell back to a preview client. ODIN itself signs people in with Cumulus ID only.
- The audit trail is hash-chained and append-only at the database level (migration `20261203000000_odin_audit.sql`, not yet applied to a live project).
- `npm audit --omit=dev` reports 0 vulnerabilities (`ws` pinned to 8.23.1 via override).

### Correctness
- Unknown exercises and scenarios are refused (400) rather than falling back to `hearth`.
- A failed database read returns 503 and no longer resets the exercise.
- A refused save or audit write fails closed (503), with a denied trail entry.
- Commands the engine ignores are recorded as `denied`, not `accepted`.
- Airframe sensing is clamped to [0, 1].
- Cold-start race no longer drops an applied step.
- Batches over 8 commands are refused whole (400).
- A step `steps` or reset `seed` sent as text (or any non-number) is refused with 400 and changes nothing. It used to be silently replaced (1 step, or seed 1107).
- A console bootstrap that may reset the exercise counts against the write limit.
- A `commands` value that is not a list, or a batch holding an item that is not one of the four command shapes, is refused whole with 400. A malformed approval used to be dropped without a trace.
- The console sends at most 8 commands per step and sends the rest on the next step. Nine quick clicks used to be refused as one batch and lost.
- The console sign-in return fails safe: a corrupt saved PKCE entry, a refused token exchange or an empty `VITE_CUMULUS_ISSUER` leaves the console signed out and does not raise an unhandled error.

### Hardening (3 Dec 2026, later)
- Requests with no caller address are no longer unlimited: a reverse proxy's address keys them, else one shared bucket.
- JSON responses send `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `Cross-Origin-Resource-Policy: same-origin`.
- Reset seeds must be whole numbers from 0 to 2^32-1.
- Auto deploy no longer runs on a schedule; it is started by hand.

### Contract (4 Dec 2026)
- `GET /api/odin/contract` is public and read-only. It returns the API version, the routes with their access level, the body, command, audit-window and rate limits, and the exercises. Values come from the same constants the server enforces (`api-contract.ts`), and the body holds no identity, token or secret. Tests: `api-contract.test.ts`, `http.test.ts`.

### Dependencies
- `npm audit` reports 0 vulnerabilities, including dev-only tooling. `npm audit fix` (no `--force`) moved `cross-spawn` past a Windows batch-file command injection advisory and `minimatch` past a denial-of-service advisory. No breaking upgrade.

### API
- Every JSON response carries `apiVersion: 1` and the `x-odin-api-version` header.
- `GET /api/odin/metrics` (commander only): per-isolate request counts by class and status. Counts are not deployment-wide.
- Structured `odin-daemon` log lines for refusals, rate limits, refused saves and failures, with no subject, token or address.
- `GET /api/odin/audit` takes `before` and `limit`, returns `nextBefore`, `truncated`, `chainVerified`.
- `POST /api/odin/step` and `POST /api/odin/reset` as documented in README.md.

### Known limits (see docs/PROGRESS.md, "Open, needs a person")
- Commander sign-in in the browser needs `VITE_CUMULUS_CLIENT_ID` (a public Cumulus ID client) and a Cumulus ID audience set on the server (`ODIN_AUDIENCE`). Without them the console stays read-only.
- Anonymous observers can advance the clock.
- The Grok App Builder injector is still on every HTML response.
- Better Auth code is still in `src/lib/auth/`, off by default and not mounted by any route.
